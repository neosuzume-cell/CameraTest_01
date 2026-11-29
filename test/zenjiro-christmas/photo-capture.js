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
  const saveScreen = document.querySelector('#local-save-screen');
  // Home-screen WebKit can omit Safari/version tokens. Do not gate saving on an OS version.
  const useLocalSaveScreen = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || navigator.standalone === true;
  let ready = false;
  let editing = false;
  let capturing = false;
  let savedFile;
  let savedURL;
  let savedDataURL;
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
    savedFile = savedURL = savedDataURL = undefined;
  }
  dialog.addEventListener('close', releasePreview);

  function pngDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('保存用画像を準備できませんでした。もう一度撮影してください。'));
      reader.readAsDataURL(blob);
    });
  }

  function saveContent(doc, dataURL, close) {
    const content = doc.createElement('div');
    content.className = 'local-save-content';
    const title = doc.createElement('h1');
    title.textContent = '写真を保存';
    const instruction = doc.createElement('p');
    instruction.textContent = '画像を長押しして「写真に追加」または「画像を保存」を選んでください。「共有」が出る場合は、そこから「画像を保存」を選んでください。';
    const image = doc.createElement('img');
    image.id = 'local-save-image';
    image.alt = '保存する記念写真';
    image.src = dataURL;
    const back = doc.createElement('button');
    back.type = 'button';
    back.textContent = 'もどる';
    back.addEventListener('click', close);
    content.append(title, instruction, image, back);
    return content;
  }

  function closeSaveScreen() {
    saveScreen.hidden = true;
    saveScreen.replaceChildren();
    document.querySelector('main').inert = false;
  }

  function openLocalSaveView(dataURL) {
    // Stay inside the installed app: no popup, native share sheet or external URL.
    saveScreen.replaceChildren(saveContent(document, dataURL, closeSaveScreen));
    if (dialog.open) dialog.close();
    document.querySelector('main').inert = true;
    saveScreen.hidden = false;
    saveScreen.scrollTop = 0;
    saveScreen.focus();
  }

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
      if (useLocalSaveScreen) {
        savedDataURL = await pngDataURL(savedFile);
        if (request !== generation) { releasePreview(); return; }
      }
      preview.src = savedURL;
      let canShare = false;
      try { canShare = Boolean(navigator.share && navigator.canShare?.({ files: [savedFile] })); } catch { /* Preview remains usable. */ }
      const mobile = matchMedia('(pointer: coarse)').matches;
      save.hidden = !useLocalSaveScreen && mobile && !canShare;
      hint.textContent = useLocalSaveScreen ? '「ほぞん」で画像を開き、画像を長押しして「写真に追加」を選んでください。' :
        canShare ? '「ほぞん」を押し、共有メニューで「画像を保存」を選んでください。' :
        mobile ? '写真を長押しして保存してください。' : '「ほぞん」でPNG画像を保存できます。';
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
    save.disabled = true;
    try {
      if (useLocalSaveScreen) {
        openLocalSaveView(savedDataURL);
      } else if (navigator.share && navigator.canShare?.({ files: [savedFile] })) {
        await navigator.share({ files: [savedFile] });
      } else {
        const link = document.createElement('a');
        link.href = savedURL;
        link.download = savedFile.name;
        document.body.append(link);
        link.click();
        link.remove();
      }
    } catch (error) {
      if (error.name !== 'AbortError') hint.textContent = '保存画面を開けませんでした。写真を長押しして保存してください。';
    } finally { save.disabled = false; }
  });

  window.addEventListener('pagehide', () => {
    generation += 1;
    if (dialog.open) dialog.close();
    releasePreview();
    closeSaveScreen();
  });
  updateButtons();
  return { setReady, composePhoto };
};
