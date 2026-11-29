window.createChristmasPhotoUI = function ({ stage, finder, onEditingChange }) {
  const normal = document.querySelector('#normal-controls');
  const editToggle = document.querySelector('#edit-toggle');
  const done = document.querySelector('#edit-done');
  const shutter = document.querySelector('#shutter');
  const cameraButton = document.querySelector('#camera-stop');
  const status = document.querySelector('#capture-status');
  const dialog = document.querySelector('#captured-photo');
  const preview = document.querySelector('#captured-image');
  const save = document.querySelector('#save-photo');
  const hint = document.querySelector('#save-hint');
  // Android must download even when launched as an installed web app.
  // iPhone/iPad use file sharing without depending on an iOS version token.
  const isAppleMobile = !/Android/i.test(navigator.userAgent) &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || navigator.standalone === true);
  let ready = false;
  let editing = false;
  let capturing = false;
  let savedFile;
  let savedURL;
  let generation = 0;

  function hasFrame() {
    return finder.srcObject?.active && finder.readyState >= 2 && finder.videoWidth > 0 && finder.videoHeight > 0;
  }

  function updateButtons() {
    normal.hidden = editing;
    editToggle.disabled = !ready || capturing;
    editToggle.setAttribute('aria-expanded', String(editing));
    shutter.disabled = !ready || editing || capturing || !hasFrame();
  }

  function setEditing(value) {
    editing = Boolean(value && ready && !capturing);
    onEditingChange(editing);
    updateButtons();
  }

  function setReady(value) {
    ready = Boolean(value);
    if (!ready && editing) setEditing(false);
    updateButtons();
  }

  editToggle.addEventListener('click', () => setEditing(true));
  done.addEventListener('click', () => setEditing(false));
  ['loadeddata', 'loadedmetadata', 'playing', 'emptied', 'timeupdate', 'pause', 'error'].forEach((type) => {
    finder.addEventListener(type, updateButtons);
  });

  function composePhoto() {
    if (!ready || !hasFrame()) throw new Error('カメラの映像を確認してから撮影してください。');
    const frame = stage.getBoundingClientRect();
    const scale = Math.min(1080 / frame.width, 1920 / frame.height);
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(frame.width * scale));
    output.height = Math.max(1, Math.round(frame.height * scale));
    const ctx = output.getContext('2d');
    if (!ctx) throw new Error('画像を合成できませんでした。');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Match the centered object-fit: cover crop of the live finder exactly.
    const cover = Math.max(output.width / finder.videoWidth, output.height / finder.videoHeight);
    ctx.drawImage(finder, (output.width - finder.videoWidth * cover) / 2,
      (output.height - finder.videoHeight * cover) / 2, finder.videoWidth * cover, finder.videoHeight * cover);
    const tree = document.querySelector('#tree-frame');
    const family = [...document.querySelectorAll('.family-member')].sort((a, b) => {
      return Number(getComputedStyle(a).zIndex) - Number(getComputedStyle(b).zIndex);
    });
    const images = [...tree.querySelectorAll('img'), ...family.map((member) => member.querySelector('img'))];
    const scaleX = output.width / frame.width;
    const scaleY = output.height / frame.height;
    for (const image of images) {
      if (!image.complete || !image.naturalWidth) throw new Error('素材の読み込みを待ってから撮影してください。');
      const rect = image.getBoundingClientRect();
      ctx.drawImage(image, (rect.left - frame.left) * scaleX, (rect.top - frame.top) * scaleY,
        rect.width * scaleX, rect.height * scaleY);
    }
    return output;
  }

  function releasePreview() {
    preview.removeAttribute('src');
    if (savedURL) URL.revokeObjectURL(savedURL);
    savedFile = savedURL = undefined;
  }
  dialog.addEventListener('close', releasePreview);

  function pngBlob(canvas) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('画像の作成に時間がかかっています。もう一度撮影してください。')), 8000);
      canvas.toBlob((blob) => {
        clearTimeout(timeout);
        if (blob) resolve(blob);
        else reject(new Error('画像を作成できませんでした。'));
      }, 'image/png');
    });
  }

  shutter.addEventListener('click', async () => {
    if (shutter.disabled || capturing) return;
    capturing = true;
    const request = ++generation;
    const cameraDisabled = cameraButton.disabled;
    cameraButton.disabled = true;
    updateButtons();
    status.textContent = '写真を作成しています…';
    let output;
    try {
      // Capture the video frame and current PNG placements before any async work.
      output = composePhoto();
      const blob = await pngBlob(output);
      if (request !== generation) return;
      releasePreview();
      savedFile = new File([blob], 'zenjiro-christmas-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png',
        { type: 'image/png' });
      savedURL = URL.createObjectURL(savedFile);
      preview.src = savedURL;
      let canShare = false;
      try { canShare = Boolean(navigator.share && (!navigator.canShare || navigator.canShare({ files: [savedFile] }))); } catch { /* Keep the preview available. */ }
      save.hidden = false;
      save.disabled = false;
      hint.textContent = isAppleMobile
        ? canShare ? '「ほぞん」を押し、共有メニューの「ファイルに保存」を選んでください。'
          : 'この環境ではファイル共有を利用できません。Safariで開いて再試行してください。'
        : '「ほぞん」を押すとPNG画像をダウンロードします。';
      dialog.showModal();
      status.textContent = '';
    } catch (error) {
      if (request === generation) status.textContent = error.message || '撮影できませんでした。';
    } finally {
      if (output) output.width = output.height = 1;
      capturing = false;
      cameraButton.disabled = cameraDisabled;
      updateButtons();
    }
  });

  save.addEventListener('click', async () => {
    if (!savedFile || save.disabled) return;
    const file = savedFile;
    const request = generation;
    const current = () => request === generation && savedFile === file;
    save.disabled = true;
    try {
      if (isAppleMobile) {
        if (!navigator.share || (navigator.canShare && !navigator.canShare({ files: [file] }))) {
          throw new Error('File sharing is unavailable');
        }
        // Call directly from this click, before any await, to keep user activation.
        await navigator.share({ files: [file] });
        if (current()) hint.textContent = '共有処理が終了しました。保存先をご確認ください。';
      } else {
        // Use a separate object URL: closing the preview must not revoke a pending download.
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name;
        link.type = 'image/png';
        document.body.append(link);
        try { link.click(); }
        finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
        if (current()) hint.textContent = 'PNGのダウンロードを開始しました。';
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    } catch (error) {
      if (current() && error.name !== 'AbortError') {
        hint.textContent = isAppleMobile
          ? 'ファイル共有を開けませんでした。Safariで開き直して再試行してください。'
          : 'ダウンロードを開始できませんでした。もう一度「ほぞん」を押してください。';
      }
    } finally { if (current()) save.disabled = false; }
  });

  window.addEventListener('pagehide', () => {
    generation += 1;
    if (dialog.open) dialog.close();
    releasePreview();
  });
  updateButtons();
  return { setReady, composePhoto };
};
