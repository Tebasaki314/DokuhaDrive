const els = {
  sourceText: document.querySelector("#sourceText"),
  fileInput: document.querySelector("#fileInput"),
  fileStatus: document.querySelector("#fileStatus"),
  loadBtn: document.querySelector("#loadBtn"),
  sampleBtn: document.querySelector("#sampleBtn"),
  modeSelect: document.querySelector("#modeSelect"),
  wpmRange: document.querySelector("#wpmRange"),
  wpmValue: document.querySelector("#wpmValue"),
  sprintRange: document.querySelector("#sprintRange"),
  sprintValue: document.querySelector("#sprintValue"),
  positionRange: document.querySelector("#positionRange"),
  bgmToggle: document.querySelector("#bgmToggle"),
  noiseToggle: document.querySelector("#noiseToggle"),
  bionicToggle: document.querySelector("#bionicToggle"),
  strictToggle: document.querySelector("#strictToggle"),
  playBtn: document.querySelector("#playBtn"),
  rewindBtn: document.querySelector("#rewindBtn"),
  forwardBtn: document.querySelector("#forwardBtn"),
  backSentenceBtn: document.querySelector("#backSentenceBtn"),
  fullscreenBtn: document.querySelector("#fullscreenBtn"),
  saveBookmarkBtn: document.querySelector("#saveBookmarkBtn"),
  resumeBookmarkBtn: document.querySelector("#resumeBookmarkBtn"),
  bookmarkCount: document.querySelector("#bookmarkCount"),
  bookmarkList: document.querySelector("#bookmarkList"),
  rsvpWord: document.querySelector("#rsvpWord"),
  lineView: document.querySelector("#lineView"),
  contextView: document.querySelector("#contextView"),
  progressBar: document.querySelector("#progressBar"),
  readPercent: document.querySelector("#readPercent"),
  eta: document.querySelector("#eta"),
  sessionLog: document.querySelector("#sessionLog"),
  stage: document.querySelector("#stage"),
  noiseCanvas: document.querySelector("#noiseCanvas"),
};

const STORAGE_KEY = "forced-focus-reader-state-v1";
const BOOKMARKS_KEY = "forced-focus-reader-bookmarks-v1";
const sampleText = `集中して読めないときは、意志だけで押し切ろうとすると疲れます。
そこで、このリーダーは本文を小さな単位に分解し、視線が迷う余地を減らします。
速すぎる速度は理解を壊しやすいので、最初は少し遅いと感じるくらいから始めてください。
少し戻る、文の先頭へ戻る、BGMを入れる、画面ノイズを切る。自分の集中が続く設定を探します。
完読のコツは、今日の一冊を一気に制覇することではなく、止まらない小さな流れを作ることです。`;

let tokens = [];
let sentences = [];
let index = 0;
let playing = false;
let timer = null;
let sprintStartedAt = null;
let totalReadThisSession = 0;
let audio = null;
let noiseAnimation = null;
let currentDocId = "";

function segmentText(text) {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  if ("Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
    return Array.from(segmenter.segment(normalized))
      .map((part) => part.segment.trim())
      .filter(Boolean);
  }

  return normalized.match(/[A-Za-z0-9]+|[\u3040-\u30ff\u3400-\u9fff]+|[^\s]/g) || [];
}

function buildSentences(text) {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[。！？.!?])\s*/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function loadText(text, keepPosition = false) {
  tokens = segmentText(text);
  sentences = buildSentences(text);
  currentDocId = makeDocumentId(text);
  index = keepPosition ? Math.min(index, Math.max(tokens.length - 1, 0)) : 0;
  els.positionRange.max = Math.max(tokens.length - 1, 0);
  updateView();
  renderBookmarks();
  saveState();
}

async function loadFile(file) {
  pause();
  setFileStatus(`${file.name} を読み込み中...`);

  try {
    const isEpub = file.name.toLowerCase().endsWith(".epub") || file.type === "application/epub+zip";
    const text = isEpub ? await extractEpubText(file) : await file.text();
    if (!text.trim()) throw new Error("本文を抽出できませんでした。");

    els.sourceText.value = text;
    loadText(text);
    setFileStatus(`${file.name} を読み込みました。抽出文字数: ${text.length.toLocaleString()}`);
  } catch (error) {
    console.error(error);
    setFileStatus(`読み込み失敗: ${error.message}`);
  }
}

async function extractEpubText(file) {
  if (!window.JSZip) {
    throw new Error("EPUB展開ライブラリを読み込めませんでした。ネットワーク接続を確認してください。");
  }

  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const containerXml = await readZipText(zip, "META-INF/container.xml");
  const containerDoc = parseXml(containerXml);
  const rootfile = firstByTag(containerDoc, "rootfile");
  const opfPath = rootfile?.getAttribute("full-path");
  if (!opfPath) throw new Error("EPUBの目録ファイルが見つかりません。");

  const opfXml = await readZipText(zip, opfPath);
  const opfDoc = parseXml(opfXml);
  const opfDir = dirname(opfPath);
  const manifest = new Map();
  allByTag(opfDoc, "item").forEach((item) => {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifest.set(id, normalizePath(`${opfDir}${href}`));
  });

  const orderedPaths = allByTag(opfDoc, "itemref")
    .map((item) => manifest.get(item.getAttribute("idref")))
    .filter(Boolean);

  const fallbackPaths = Object.values(zip.files)
    .map((entry) => entry.name)
    .filter((name) => /\.(xhtml|html?)$/i.test(name) && !/nav|toc/i.test(name))
    .sort((a, b) => a.localeCompare(b, "ja"));

  const contentPaths = orderedPaths.length ? orderedPaths : fallbackPaths;
  const chapters = [];
  for (const path of contentPaths) {
    const entry = zip.file(path);
    if (!entry) continue;
    const html = await entry.async("text");
    const chapterText = htmlToReadableText(html);
    if (chapterText) chapters.push(chapterText);
  }

  if (!chapters.length) throw new Error("本文XHTMLを見つけられません。DRM付きEPUBは読み込めません。");
  return chapters.join("\n\n");
}

async function readZipText(zip, path) {
  const entry = zip.file(path);
  if (!entry) throw new Error(`${path} がEPUB内にありません。`);
  return entry.async("text");
}

function parseXml(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("EPUBのXMLを解析できません。");
  return doc;
}

function firstByTag(doc, tagName) {
  return doc.getElementsByTagNameNS("*", tagName)[0] || doc.getElementsByTagName(tagName)[0];
}

function allByTag(doc, tagName) {
  const namespaced = Array.from(doc.getElementsByTagNameNS("*", tagName));
  return namespaced.length ? namespaced : Array.from(doc.getElementsByTagName(tagName));
}

function htmlToReadableText(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, svg, img, audio, video, nav, header, footer").forEach((node) => node.remove());
  doc.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  doc.querySelectorAll("p, div, section, article, h1, h2, h3, h4, h5, h6, li, blockquote").forEach((node) => {
    node.append(document.createTextNode("\n"));
  });
  return doc.body.textContent
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function dirname(path) {
  const index = path.lastIndexOf("/");
  return index >= 0 ? `${path.slice(0, index + 1)}` : "";
}

function normalizePath(path) {
  const parts = [];
  path.split("/").forEach((part) => {
    if (!part || part === ".") return;
    if (part === "..") {
      parts.pop();
      return;
    }
    parts.push(part);
  });
  return parts.join("/");
}

function setFileStatus(message) {
  els.fileStatus.textContent = message;
}

function makeDocumentId(text) {
  const normalized = text.replace(/\s+/g, " ").trim();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return normalized ? `doc-${(hash >>> 0).toString(16)}-${normalized.length}` : "";
}

function getBookmarks() {
  try {
    const value = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function setBookmarks(bookmarks) {
  localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(bookmarks.slice(0, 80)));
}

function currentBookTitle() {
  const firstLine = els.sourceText.value
    .split(/\n+/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine ? firstLine.slice(0, 42) : "無題の本";
}

function currentPreview() {
  return tokens.slice(index, Math.min(tokens.length, index + 18)).join("").slice(0, 90);
}

function saveBookmark() {
  if (!tokens.length) {
    setFileStatus("本文を読み込んでからしおりを保存してください。");
    return;
  }

  const percent = tokens.length ? Math.round((index / tokens.length) * 100) : 0;
  const bookmark = {
    id: `${currentDocId}-${Date.now()}`,
    docId: currentDocId,
    title: currentBookTitle(),
    index,
    total: tokens.length,
    percent,
    preview: currentPreview(),
    updatedAt: new Date().toISOString(),
  };
  const others = getBookmarks().filter((item) => !(item.docId === currentDocId && item.index === index));
  setBookmarks([bookmark, ...others]);
  renderBookmarks();
  setFileStatus(`しおりを保存しました: ${percent}%`);
}

function resumeLatestBookmark() {
  const bookmark = getBookmarks().find((item) => item.docId === currentDocId);
  if (!bookmark) {
    setFileStatus("この本文のしおりはまだありません。");
    return;
  }
  goToBookmark(bookmark.id);
}

function goToBookmark(id) {
  const bookmark = getBookmarks().find((item) => item.id === id);
  if (!bookmark) return;
  if (bookmark.docId !== currentDocId) {
    setFileStatus("このしおりは別の本文用です。同じ本文を読み込んでから再開してください。");
    return;
  }

  pause();
  index = Math.max(0, Math.min(tokens.length - 1, bookmark.index));
  updateView();
  saveState();
  setFileStatus(`しおりから再開しました: ${bookmark.percent}%`);
}

function deleteBookmark(id) {
  setBookmarks(getBookmarks().filter((item) => item.id !== id));
  renderBookmarks();
}

function renderBookmarks() {
  const bookmarks = getBookmarks().filter((item) => !currentDocId || item.docId === currentDocId);
  els.bookmarkCount.textContent = `${bookmarks.length}件`;

  if (!bookmarks.length) {
    els.bookmarkList.innerHTML = `<p class="bookmark-empty">この本文のしおりはまだありません。</p>`;
    return;
  }

  els.bookmarkList.innerHTML = bookmarks.map((bookmark) => `
    <article class="bookmark-item" data-bookmark-id="${escapeHtml(bookmark.id)}">
      <div class="bookmark-main">
        <div class="bookmark-meta">
          <span>${escapeHtml(String(bookmark.percent))}%</span>
          <span>${escapeHtml(formatDateTime(bookmark.updatedAt))}</span>
        </div>
        <p class="bookmark-preview">${escapeHtml(bookmark.preview || bookmark.title || "しおり")}</p>
      </div>
      <div class="bookmark-buttons">
        <button class="bookmark-open" type="button">再開</button>
        <button class="bookmark-delete" type="button">削除</button>
      </div>
    </article>
  `).join("");
}

function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function tokenDuration(token) {
  const base = 60000 / Number(els.wpmRange.value);
  const lengthBonus = Math.min(Math.max(token.length - 2, 0) * 18, 120);
  const punctuationBonus = /[。！？.!?]/.test(token) ? base * 1.8 : /[、，,;:]/.test(token) ? base * 0.9 : 0;
  return base + lengthBonus + punctuationBonus;
}

function emphasize(token) {
  if (!els.bionicToggle.checked || token.length < 3) return escapeHtml(token);
  const cut = Math.max(1, Math.ceil(token.length * 0.42));
  return `<span class="strong-start">${escapeHtml(token.slice(0, cut))}</span>${escapeHtml(token.slice(cut))}`;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[char]);
}

function updateView() {
  const token = tokens[index] || "本文を貼り付け";
  const mode = els.modeSelect.value;
  els.rsvpWord.hidden = mode !== "rsvp";
  els.lineView.hidden = mode !== "line";
  els.rsvpWord.innerHTML = emphasize(token);
  updateLineView();
  updateContext();

  const percent = tokens.length ? Math.round((index / tokens.length) * 100) : 0;
  els.progressBar.style.width = `${percent}%`;
  els.readPercent.textContent = `${percent}%`;
  els.positionRange.value = index;

  const remaining = Math.max(tokens.length - index, 0);
  const minutes = remaining / Number(els.wpmRange.value);
  els.eta.textContent = formatTime(minutes * 60);
  els.sessionLog.textContent = tokens.length
    ? `${tokens.length.toLocaleString()}語中 ${index.toLocaleString()}語目。今回の読書: ${totalReadThisSession.toLocaleString()}語。`
    : "まだ開始していません。";
}

function updateLineView() {
  const before = tokens.slice(Math.max(0, index - 10), index).join("");
  const current = tokens[index] || "";
  const after = tokens.slice(index + 1, Math.min(tokens.length, index + 12)).join("");
  els.lineView.innerHTML = `<span class="before">${escapeHtml(before)}</span><span class="current">${emphasize(current)}</span><span class="after">${escapeHtml(after)}</span>`;
}

function updateContext() {
  if (!tokens.length) {
    els.contextView.textContent = "Kindleの本文を貼るか、TXTファイルを読み込んで開始します。";
    return;
  }

  const around = tokens.slice(Math.max(0, index - 6), Math.min(tokens.length, index + 7)).join("");
  els.contextView.textContent = around;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "--:--";
  const rounded = Math.max(0, Math.round(seconds));
  const mins = Math.floor(rounded / 60);
  const secs = String(rounded % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

function play() {
  if (!tokens.length) {
    loadText(els.sourceText.value || sampleText);
  }
  if (!tokens.length) return;

  playing = true;
  sprintStartedAt ||= Date.now();
  els.playBtn.textContent = "⏸";
  startBgmIfNeeded();
  tick();
}

function pause() {
  playing = false;
  clearTimeout(timer);
  timer = null;
  els.playBtn.textContent = "▶";
  saveState();
}

function tick() {
  if (!playing) return;
  if (index >= tokens.length - 1) {
    index = tokens.length - 1;
    updateView();
    pause();
    els.sessionLog.textContent = "完読です。ここまで来たのはちゃんと強いです。";
    return;
  }

  const elapsedMinutes = sprintStartedAt ? (Date.now() - sprintStartedAt) / 60000 : 0;
  if (elapsedMinutes >= Number(els.sprintRange.value)) {
    pause();
    els.sessionLog.textContent = `${els.sprintRange.value}分スプリント完了。短く止めるのも集中の一部です。`;
    return;
  }

  const duration = tokenDuration(tokens[index]);
  timer = setTimeout(() => {
    index += 1;
    totalReadThisSession += 1;
    updateView();
    tick();
  }, duration);
}

function jump(amount) {
  index = Math.max(0, Math.min(tokens.length - 1, index + amount));
  updateView();
  saveState();
}

function backToSentenceStart() {
  const currentText = tokens.slice(0, index + 1).join("");
  const lastBreak = Math.max(
    currentText.lastIndexOf("。", currentText.length - 2),
    currentText.lastIndexOf("！", currentText.length - 2),
    currentText.lastIndexOf("？", currentText.length - 2),
    currentText.lastIndexOf(".", currentText.length - 2),
    currentText.lastIndexOf("!", currentText.length - 2),
    currentText.lastIndexOf("?", currentText.length - 2),
  );
  if (lastBreak < 0) {
    index = 0;
  } else {
    const prefix = currentText.slice(0, lastBreak + 1);
    index = segmentText(prefix).length;
  }
  updateView();
  saveState();
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    text: els.sourceText.value,
    index,
    wpm: els.wpmRange.value,
    mode: els.modeSelect.value,
    bionic: els.bionicToggle.checked,
    strict: els.strictToggle.checked,
    sprint: els.sprintRange.value,
  }));
}

function restoreState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    const state = JSON.parse(raw);
    els.sourceText.value = state.text || "";
    els.wpmRange.value = state.wpm || "320";
    els.modeSelect.value = state.mode || "rsvp";
    els.bionicToggle.checked = state.bionic ?? true;
    els.strictToggle.checked = state.strict ?? true;
    els.sprintRange.value = state.sprint || "15";
    index = Number(state.index) || 0;
    if (els.sourceText.value) loadText(els.sourceText.value, true);
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
}

function startBgmIfNeeded() {
  if (!els.bgmToggle.checked || audio) return;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioContext();
  const gain = ctx.createGain();
  gain.gain.value = 0.045;
  gain.connect(ctx.destination);

  const oscillators = [110, 165, 220].map((frequency) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = frequency;
    osc.connect(gain);
    osc.start();
    return osc;
  });

  audio = { ctx, gain, oscillators };
}

function stopBgm() {
  if (!audio) return;
  audio.oscillators.forEach((osc) => osc.stop());
  audio.ctx.close();
  audio = null;
}

function drawNoise() {
  const canvas = els.noiseCanvas;
  const ctx = canvas.getContext("2d");
  const width = canvas.width = canvas.offsetWidth;
  const height = canvas.height = canvas.offsetHeight;
  const image = ctx.createImageData(width, height);
  for (let i = 0; i < image.data.length; i += 4) {
    const shade = Math.random() * 255;
    image.data[i] = shade;
    image.data[i + 1] = shade;
    image.data[i + 2] = shade;
    image.data[i + 3] = 42;
  }
  ctx.putImageData(image, 0, 0);
  noiseAnimation = requestAnimationFrame(drawNoise);
}

function setNoise(enabled) {
  els.stage.classList.toggle("noise", enabled);
  cancelAnimationFrame(noiseAnimation);
  if (enabled) drawNoise();
}

els.playBtn.addEventListener("click", () => playing ? pause() : play());
els.rewindBtn.addEventListener("click", () => jump(-Math.max(3, Math.round(Number(els.wpmRange.value) / 12))));
els.forwardBtn.addEventListener("click", () => jump(Math.max(3, Math.round(Number(els.wpmRange.value) / 12))));
els.backSentenceBtn.addEventListener("click", backToSentenceStart);
els.saveBookmarkBtn.addEventListener("click", saveBookmark);
els.resumeBookmarkBtn.addEventListener("click", resumeLatestBookmark);
els.loadBtn.addEventListener("click", () => loadText(els.sourceText.value));
els.sampleBtn.addEventListener("click", () => {
  els.sourceText.value = sampleText;
  loadText(sampleText);
});
els.fileInput.addEventListener("change", async () => {
  const [file] = els.fileInput.files;
  if (!file) return;
  await loadFile(file);
});
els.modeSelect.addEventListener("change", () => {
  updateView();
  saveState();
});
els.wpmRange.addEventListener("input", () => {
  els.wpmValue.textContent = els.wpmRange.value;
  updateView();
  saveState();
});
els.sprintRange.addEventListener("input", () => {
  els.sprintValue.textContent = els.sprintRange.value;
  saveState();
});
els.positionRange.addEventListener("input", () => {
  index = Number(els.positionRange.value);
  updateView();
  saveState();
});
els.bookmarkList.addEventListener("click", (event) => {
  const item = event.target.closest(".bookmark-item");
  if (!item) return;
  const id = item.dataset.bookmarkId;
  if (event.target.closest(".bookmark-open")) goToBookmark(id);
  if (event.target.closest(".bookmark-delete")) deleteBookmark(id);
});
els.bionicToggle.addEventListener("change", updateView);
els.noiseToggle.addEventListener("change", () => setNoise(els.noiseToggle.checked));
els.bgmToggle.addEventListener("change", () => {
  if (!els.bgmToggle.checked) stopBgm();
});
els.fullscreenBtn.addEventListener("click", async () => {
  document.body.classList.toggle("fullscreen-focus");
  if (!document.fullscreenElement) {
    await document.documentElement.requestFullscreen?.();
  } else {
    await document.exitFullscreen?.();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && els.strictToggle.checked) pause();
});
document.addEventListener("keydown", (event) => {
  if (event.code === "Space") {
    event.preventDefault();
    playing ? pause() : play();
  }
  if (event.key === "ArrowLeft") jump(-5);
  if (event.key === "ArrowRight") jump(5);
});
window.addEventListener("beforeunload", saveState);

restoreState();
els.wpmValue.textContent = els.wpmRange.value;
els.sprintValue.textContent = els.sprintRange.value;
updateView();
renderBookmarks();
