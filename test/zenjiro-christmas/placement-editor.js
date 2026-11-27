/* Local layout editor. Coordinates use the portrait stage, not viewport pixels. */
window.createSnowPlacementEditor = function ({ stage, controls, targets, initialLayout }) {
  const choose = controls.querySelector('#choose-placement');
  const selectedLabel = controls.querySelector('#placement-selection');
  const output = controls.querySelector('#placement-output');
  const download = controls.querySelector('#placement-download');
  const panel = controls.querySelector('#placement-data');
  const pointers = new Map();
  const items = targets.map((target) => {
    const saved = initialLayout?.targets.find((item) => item.id === target.id);
    // Exported width and scale are rounded independently. Deriving the working
    // scale from width preserves both values when exported again to five decimals.
    const initial = saved ? { x: saved.x, bottom: saved.bottom,
      width: saved.baseWidth, scale: saved.width / saved.baseWidth } : { ...target.placement };
    return { ...target, order: saved?.order ?? target.order,
      initial, placement: { ...initial } };
  });
  let enabled = false;
  let selected;
  let gesture;
  let downloadURL;
  const outline = document.createElement('canvas');
  outline.id = 'selection-outline';
  outline.setAttribute('aria-hidden', 'true');
  outline.hidden = true;
  stage.append(outline);
  const contours = new Map();
  let outlineFrame;
  const outlineObserver = new ResizeObserver(queueOutline);

  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

  function halfHeight(item, frame) {
    return item.element.getBoundingClientRect().height / frame.height * 50;
  }

  function place(item) {
    const { x, bottom, scale } = item.placement;
    item.element.style.left = x + '%';
    item.element.style.bottom = bottom + '%';
    item.element.style.width = item.initial.width * scale + '%';
    item.element.style.zIndex = item.order;
    if (selected === item) queueOutline();
  }

  function clearGesture() {
    const ids = [...pointers.keys()];
    pointers.clear();
    gesture = undefined;
    stage.classList.remove('placement-dragging');
    for (const id of ids) {
      if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    }
  }

  function select(item) {
    clearGesture();
    outlineObserver.disconnect();
    cancelAnimationFrame(outlineFrame);
    selected?.element.classList.remove('placement-selected');
    selected = item;
    selected?.element.classList.add('placement-selected');
    outline.hidden = !selected;
    if (selected) {
      outlineObserver.observe(selected.element);
      outlineObserver.observe(stage);
      queueOutline();
    }
    stage.classList.toggle('placement-adjusting', Boolean(selected));
    selectedLabel.textContent = selected
      ? selected.name
      : '「えらぶ」で調整する対象を選んでください。';
  }

  function queueOutline() {
    cancelAnimationFrame(outlineFrame);
    if (selected) outlineFrame = requestAnimationFrame(drawOutline);
  }

  function drawOutline() {
    if (!selected || !enabled) return;
    const images = [...selected.element.querySelectorAll('img')].filter((image) => {
      return !image.hidden && image.complete && image.naturalWidth;
    });
    if (!images.length) return;
    const bounds = images.map((image) => image.getBoundingClientRect());
    const left = Math.min(...bounds.map((rect) => rect.left));
    const top = Math.min(...bounds.map((rect) => rect.top));
    const width = Math.max(...bounds.map((rect) => rect.right)) - left;
    const height = Math.max(...bounds.map((rect) => rect.bottom)) - top;
    if (!width || !height) return;
    const key = selected.id + ':' + images.map((image) => image.currentSrc || image.src).join('|');
    let contour = contours.get(key);
    if (!contour) {
      const mask = document.createElement('canvas');
      const scale = 320 / Math.max(width, height);
      mask.width = Math.max(1, Math.round(width * scale));
      mask.height = Math.max(1, Math.round(height * scale));
      const context = mask.getContext('2d');
      images.forEach((image, index) => {
        const rect = bounds[index];
        context.drawImage(image, (rect.left - left) / width * mask.width,
          (rect.top - top) / height * mask.height,
          rect.width / width * mask.width, rect.height / height * mask.height);
      });
      let pixels;
      try { pixels = context.getImageData(0, 0, mask.width, mask.height).data; }
      catch { return; }
      const opaque = (x, y) => x >= 0 && x < mask.width && y >= 0 && y < mask.height &&
        pixels[(y * mask.width + x) * 4 + 3] >= 96;
      const stride = mask.width + 1;
      const edges = new Map();
      const addEdge = (start, end) => {
        if (!edges.has(start)) edges.set(start, []);
        edges.get(start).push(end);
      };
      // Match the Crayon Shin-chan prototype's alpha-mask contour and dashes.
      for (let y = 0; y < mask.height; y++) {
        for (let x = 0; x < mask.width; x++) {
          if (!opaque(x, y)) continue;
          const corner = y * stride + x;
          if (!opaque(x, y - 1)) addEdge(corner, corner + 1);
          if (!opaque(x + 1, y)) addEdge(corner + 1, corner + stride + 1);
          if (!opaque(x, y + 1)) addEdge(corner + stride + 1, corner + stride);
          if (!opaque(x - 1, y)) addEdge(corner + stride, corner);
        }
      }
      const paths = [];
      while (edges.size) {
        const start = edges.keys().next().value;
        const path = [start];
        let vertex = start;
        do {
          const outgoing = edges.get(vertex);
          const next = outgoing.pop();
          if (!outgoing.length) edges.delete(vertex);
          vertex = next;
          path.push(vertex);
        } while (vertex !== start);
        if (path.length > 8) paths.push(path);
      }
      contour = { paths, stride, width: mask.width, height: mask.height };
      contours.set(key, contour);
    }
    const frame = stage.getBoundingClientRect();
    const ratio = Math.min(devicePixelRatio || 1, 2);
    outline.width = Math.ceil(frame.width * ratio);
    outline.height = Math.ceil(frame.height * ratio);
    const context = outline.getContext('2d');
    context.scale(ratio, ratio);
    context.translate(left - frame.left, top - frame.top);
    for (const path of contour.paths) {
      context.beginPath();
      path.forEach((vertex, index) => {
        const x = (vertex % contour.stride) * width / contour.width;
        const y = Math.floor(vertex / contour.stride) * height / contour.height;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.closePath();
      context.lineJoin = 'round';
      context.setLineDash([4, 3]);
      context.lineWidth = 3;
      context.strokeStyle = '#073b22';
      context.stroke();
      context.lineWidth = 1.75;
      context.strokeStyle = '#5be885';
      context.stroke();
    }
  }
  items.forEach((item) => item.element.querySelectorAll('img').forEach((image) => {
    image.addEventListener('load', queueOutline);
  }));

  function setEnabled(value) {
    value = Boolean(value);
    if (value === enabled) return;
    enabled = value;
    controls.hidden = !enabled;
    if (!enabled) select(undefined);
  }

  choose.addEventListener('click', () => {
    if (enabled) select(items[items.indexOf(selected) + 1]);
  });

  function containsPoint(item, x, y) {
    // Include the golden topper protruding beyond the tree frame.
    const elements = [item.element, ...item.element.querySelectorAll('img')];
    return elements.some((element) => {
      const rect = element.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    });
  }

  function geometry() {
    const [a, b] = [...pointers.values()];
    if (!a) return undefined;
    if (!b) return { x: a.x, y: a.y, distance: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      distance: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  function beginGesture() {
    const start = geometry();
    if (!start || !selected) { gesture = undefined; return; }
    const frame = stage.getBoundingClientRect();
    gesture = { start, x: selected.placement.x, scale: selected.placement.scale,
      centerY: selected.placement.bottom + halfHeight(selected, frame) };
  }

  stage.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button, input, select, textarea, a')) return;
    if (!enabled || !selected || pointers.size >= 2 ||
        (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (!pointers.size && !containsPoint(selected, event.clientX, event.clientY)) return;
    event.preventDefault();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('placement-dragging');
    beginGesture();
  });

  stage.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId) || !gesture || !selected) return;
    event.preventDefault();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const current = geometry();
    const frame = stage.getBoundingClientRect();
    const { start, x, centerY, scale } = gesture;
    const nextScale = start.distance >= 4 && current.distance > 0
      ? scale * current.distance / start.distance : scale;
    selected.placement.scale = clamp(nextScale, 2 / selected.initial.width, 220 / selected.initial.width);
    selected.placement.x = clamp(x + (current.x - start.x) * 100 / frame.width, 0, 100);
    place(selected);
    selected.placement.bottom = clamp(centerY - (current.y - start.y) * 100 / frame.height, 0, 100) -
      halfHeight(selected, frame);
    place(selected);
    invalidateOutput();
  });

  function endPointer(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
    beginGesture();
    if (!pointers.size) stage.classList.remove('placement-dragging');
  }
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => stage.addEventListener(type, endPointer));
  stage.addEventListener('gesturestart', (event) => {
    if (enabled && selected) event.preventDefault();
  }, { passive: false });

  stage.addEventListener('wheel', (event) => {
    if (!enabled || !selected || !event.deltaY || event.ctrlKey) return;
    event.preventDefault();
    clearGesture();
    const frame = stage.getBoundingClientRect();
    const centerY = selected.placement.bottom + halfHeight(selected, frame);
    const unitsPerNotch = event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? 1 : 100;
    const factor = 1.02 ** clamp(-event.deltaY / unitsPerNotch, -100, 100);
    selected.placement.scale = clamp(selected.placement.scale * factor,
      2 / selected.initial.width, 220 / selected.initial.width);
    place(selected);
    selected.placement.bottom = centerY - halfHeight(selected, frame);
    place(selected);
    invalidateOutput();
  }, { passive: false });

  function invalidateOutput() {
    panel.hidden = true;
    if (downloadURL) URL.revokeObjectURL(downloadURL);
    downloadURL = undefined;
    download.removeAttribute('href');
  }

  function exportLayout() {
    const round = (value) => Number(value.toFixed(5));
    return {
      version: 1, units: 'stage-percent', anchor: 'bottom-center',
      targets: items.map((item) => ({
        id: item.id, name: item.name,
        x: round(item.placement.x), bottom: round(item.placement.bottom),
        scale: round(item.placement.scale), baseWidth: item.initial.width,
        width: round(item.initial.width * item.placement.scale), order: item.order
      }))
    };
  }

  controls.querySelector('#export-placement').addEventListener('click', () => {
    if (!enabled) return;
    invalidateOutput();
    output.value = JSON.stringify(exportLayout(), null, 2);
    downloadURL = URL.createObjectURL(new Blob([output.value], { type: 'application/json' }));
    download.href = downloadURL;
    download.download = 'zenjiro-christmas-layout.json';
    panel.hidden = false;
  });
  function reset() {
    select(undefined);
    items.forEach((item) => { item.placement = { ...item.initial }; place(item); });
    invalidateOutput();
  }
  controls.querySelector('#reset-placement').addEventListener('click', () => {
    if (enabled) reset();
  });
  window.addEventListener('resize', clearGesture);
  window.addEventListener('blur', clearGesture);
  window.addEventListener('pagehide', () => { clearGesture(); invalidateOutput(); });
  reset();
  return { setEnabled, exportLayout, reset };
};
