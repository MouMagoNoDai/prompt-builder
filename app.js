const DEFAULT_CONFIG = {
  version: 1,
  roles: ["指定なし", "研究アシスタント", "プログラマー", "文章編集者"],
  fields: [
    { id: "purpose", label: "目的", type: "textarea", placeholder: "例：既存手法と提案手法を比較したい" },
    { id: "context", label: "背景", type: "textarea", placeholder: "例：研究テーマや前提条件" },
    { id: "resources", label: "入力・参考資料", type: "textarea", placeholder: "使用するデータ、URL、コードなど" },
    { id: "instructions", label: "具体的な指示", type: "textarea", placeholder: "例：関連論文を調査して比較する" },
    { id: "constraints", label: "制約・条件", type: "textarea", placeholder: "例：査読付き論文を優先し、出典を明記する" },
    { id: "output", label: "出力形式", type: "textarea", placeholder: "例：Markdown形式の比較表" },
    { id: "criteria", label: "評価基準", type: "textarea", placeholder: "例：情報の正確性、比較の公平性" }
  ]
};

const $ = id => document.getElementById(id);
const state = {
  database: null,
  config: structuredClone(DEFAULT_CONFIG),
  genres: [],
  records: [],
  values: {},
  role: "指定なし",
  selectedRecord: null,
  editingFieldId: null,
  saving: false,
  saveResetTimer: null
};

function setStatus(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function safeName(value) {
  return value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/[. ]+$/g, "");
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function datePrefix(date = new Date()) {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}_`;
}

function validWorkFolderName(name) {
  const match = /^(\d{4})(\d{2})(\d{2})_(\S(?:.*\S)?)$/.exec(name);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() + 1 === month && date.getDate() === day;
}

function selectedGenre() {
  return state.genres.find(genre => genre.name === $("genreSelect").value);
}

function selectedFolder() {
  return selectedGenre()?.folders.find(folder => folder.name === $("folderSelect").value);
}

function validConfig(value) {
  return value && value.version === 1 && Array.isArray(value.fields) && Array.isArray(value.roles);
}

async function readJson(directory, name) {
  const handle = await directory.getFileHandle(name);
  const file = await handle.getFile();
  return JSON.parse(await file.text());
}

async function writeTextFile(directory, name, text) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(text);
  } finally {
    await writer.close();
  }
}

async function writeJson(directory, name, value) {
  await writeTextFile(directory, name, JSON.stringify(value, null, 2) + "\n");
}

function setSaveButton(phase) {
  const button = $("saveButton");
  button.classList.toggle("is-saving", phase === "saving");
  button.classList.toggle("is-saved", phase === "saved");
  button.textContent = phase === "saving" ? "保存中…" : phase === "saved" ? "✓ 保存しました" : "履歴に保存";
  button.disabled = !state.database || !selectedFolder() || phase !== "idle";
  button.setAttribute("aria-busy", String(phase === "saving"));
}

async function connectDatabase() {
  if (!window.showDirectoryPicker) {
    setStatus("このブラウザはフォルダへの保存に対応していません。Chrome または Edge で開いてください。", true);
    return;
  }
  try {
    const directory = await window.showDirectoryPicker({ id: "prompt-builder-database", mode: "readwrite" });
    if (directory.name !== "database") {
      setStatus("名前が database のフォルダを選択してください。", true);
      return;
    }
    state.database = directory;
    try {
      const loaded = await readJson(directory, "config.json");
      if (!validConfig(loaded)) throw new Error("設定ファイルの形式が正しくありません。");
      state.config = loaded;
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
      state.config = structuredClone(DEFAULT_CONFIG);
      await writeJson(directory, "config.json", state.config);
    }
    let hasGenre = false;
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === "directory" && /^\d{2,}[^\\/]+$/.test(name)) {
        hasGenre = true;
        break;
      }
    }
    if (!hasGenre) {
      for (const name of ["01研究", "02ブログ", "03その他"]) {
        await directory.getDirectoryHandle(name, { create: true });
      }
    }
    state.role = state.config.roles[0] || "指定なし";
    state.values = {};
    await refreshDatabase();
    renderBuilder();
    setStatus(`保存先：${directory.name}　変更と履歴はこのフォルダに保存されます。`);
    $("connectButton").textContent = "database を選び直す";
    for (const id of ["genreSelect", "addGenreButton", "addFieldButton", "historySearch", "refreshButton"]) $(id).disabled = false;
    $("addFolderButton").disabled = !selectedGenre();
    $("folderSelect").disabled = !selectedGenre();
    setSaveButton("idle");
  } catch (error) {
    if (error.name !== "AbortError") setStatus(`フォルダを開けませんでした：${error.message}`, true);
  }
}

async function refreshDatabase() {
  if (!state.database) return;
  const previousGenre = $("genreSelect").value;
  const previousFolder = $("folderSelect").value;
  const genres = [];
  for await (const [name, handle] of state.database.entries()) {
    if (handle.kind === "directory" && /^\d{2,}[^\\/]+$/.test(name)) genres.push({ name, handle, folders: [] });
  }
  genres.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }));
  state.genres = genres;
  const select = $("genreSelect");
  select.replaceChildren();
  for (const genre of genres) select.add(new Option(genre.name, genre.name));
  if (genres.some(g => g.name === previousGenre)) select.value = previousGenre;
  if (!genres.length) select.add(new Option("ジャンルを追加してください", ""));
  const records = [];
  for (const genre of genres) {
    await readRecordsFromFolder(genre.handle, genre.name, "", records);
    for await (const [name, handle] of genre.handle.entries()) {
      if (handle.kind !== "directory") continue;
      genre.folders.push({ name, handle });
      await readRecordsFromFolder(handle, genre.name, name, records);
      let textDirectory = null;
      let metaDirectory = null;
      for await (const [childName, childHandle] of handle.entries()) {
        if (childHandle.kind !== "directory") continue;
        if (childName === "txt") textDirectory = childHandle;
        if (childName === "json") metaDirectory = childHandle;
      }
      if (textDirectory) await readRecordsFromFolder(textDirectory, genre.name, name, records, metaDirectory);
    }
    genre.folders.sort((a, b) => b.name.localeCompare(a.name, "ja", { numeric: true }));
  }
  records.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  state.records = records;
  state.selectedRecord = null;
  renderFolderSelect(previousGenre === select.value ? previousFolder : null);
  renderHistory();
}

async function readRecordsFromFolder(directory, genreName, folderName, records, metaDirectory = directory) {
  for await (const [name, handle] of directory.entries()) {
    if (handle.kind !== "file") continue;
    try {
      if (name.toLowerCase().endsWith(".txt")) {
        const file = await handle.getFile();
        const prompt = await file.text();
        const metaName = name.slice(0, -4) + ".meta.json";
        let meta = null;
        if (metaDirectory) {
          try { meta = await readJson(metaDirectory, metaName); }
          catch (error) { if (error.name !== "NotFoundError") console.warn("補助情報を読み込めませんでした", metaName, error); }
        }
        const fallbackTitle = name.replace(/^\d{8}-\d{6}_/, "").replace(/_[a-z0-9-]{8}\.txt$/i, "").replace(/_\d{2}\.txt$/i, "").replace(/\.txt$/i, "") || "無題のプロンプト";
        records.push({
          ...(meta && meta.version === 1 ? meta : {}),
          id: meta?.id || `${genreName}/${folderName}/${name}`,
          title: meta?.title || fallbackTitle,
          createdAt: meta?.createdAt || new Date(file.lastModified).toISOString(),
          prompt,
          genreName, folderName,
          fileName: name,
          metaFileName: meta ? metaName : null,
          textDirectoryHandle: directory,
          metaDirectoryHandle: metaDirectory
        });
      } else if (name.toLowerCase().endsWith(".json") && !name.toLowerCase().endsWith(".meta.json")) {
        const record = await readJson(directory, name);
        if (record.version === 1 && typeof record.prompt === "string") {
          records.push({ ...record, genreName, folderName, fileName: name, metaFileName: null, textDirectoryHandle: directory, metaDirectoryHandle: null });
        }
      }
    } catch (error) {
      console.warn("履歴を読み込めませんでした", genreName, folderName, name, error);
    }
  }
}

function renderFolderSelect(preferredFolder = null) {
  const genre = selectedGenre();
  const select = $("folderSelect");
  select.replaceChildren();
  if (!genre) {
    select.add(new Option("先にジャンルを選択してください", ""));
    select.disabled = true;
    $("addFolderButton").disabled = true;
  } else {
    for (const folder of genre.folders) select.add(new Option(folder.name, folder.name));
    if (state.records.some(record => record.genreName === genre.name && !record.folderName)) {
      select.add(new Option("直下の既存履歴（参照のみ）", ""));
    }
    if (!select.options.length) select.add(new Option("作業フォルダを作成してください", ""));
    if (preferredFolder !== null && [...select.options].some(option => option.value === preferredFolder)) select.value = preferredFolder;
    select.disabled = false;
    $("addFolderButton").disabled = false;
  }
  setSaveButton(state.saving ? "saving" : "idle");
}

async function saveConfig() {
  if (!state.database) return;
  await writeJson(state.database, "config.json", state.config);
}

function createButton(text, title, handler, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  button.textContent = text;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.disabled = disabled;
  button.addEventListener("click", handler);
  return button;
}

function renderBuilder() {
  const roles = $("roleOptions");
  roles.replaceChildren();
  for (const role of state.config.roles) {
    const label = document.createElement("label");
    label.className = "radio-pill";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "role";
    input.value = role;
    input.checked = state.role === role;
    input.addEventListener("change", () => { state.role = role; updatePreview(); });
    label.append(input, document.createTextNode(role));
    roles.append(label);
  }
  const container = $("fields");
  container.replaceChildren();
  state.config.fields.forEach((field, index) => {
    const block = document.createElement("div");
    block.className = "field-block";
    const top = document.createElement("div");
    top.className = "field-top";
    const label = document.createElement("label");
    label.className = "field-label";
    label.textContent = field.label;
    label.htmlFor = `field-${field.id}`;
    const tools = document.createElement("div");
    tools.className = "field-tools";
    tools.append(
      createButton("↑", "上に移動", () => moveField(index, -1), index === 0 || !state.database),
      createButton("↓", "下に移動", () => moveField(index, 1), index === state.config.fields.length - 1 || !state.database),
      createButton("✎", "項目を編集", () => openFieldDialog(field.id), !state.database),
      createButton("×", "項目を削除", () => deleteField(field.id), !state.database)
    );
    top.append(label, tools);
    block.append(top);
    const input = document.createElement(field.type === "textarea" ? "textarea" : "input");
    input.id = `field-${field.id}`;
    if (field.type === "checkbox") {
      input.type = "checkbox";
      input.checked = Boolean(state.values[field.id]);
      const row = document.createElement("label");
      row.className = "custom-check";
      row.append(input, document.createTextNode(field.placeholder || "該当する場合に選択"));
      block.append(row);
    } else {
      if (field.type === "text") input.type = "text";
      input.placeholder = field.placeholder || "入力してください";
      input.value = state.values[field.id] || "";
      block.append(input);
    }
    input.addEventListener(field.type === "checkbox" ? "change" : "input", () => {
      state.values[field.id] = field.type === "checkbox" ? input.checked : input.value;
      updatePreview();
    });
    container.append(block);
  });
  updatePreview();
}

function buildPrompt() {
  const lines = [];
  if (state.role && state.role !== "指定なし") lines.push(`あなたは${state.role}です。`);
  for (const field of state.config.fields) {
    const value = state.values[field.id];
    if (field.type === "checkbox") {
      if (value) lines.push(`## ${field.label}\n${field.placeholder || "はい"}`);
    } else if (String(value || "").trim()) {
      lines.push(`## ${field.label}\n${String(value).trim()}`);
    }
  }
  const extras = [];
  if ($("askQuestions").checked) extras.push("重要な情報が不足している場合は、回答前に確認してください。");
  if ($("citeSources").checked) extras.push("根拠・出典を明記してください。");
  if (extras.length) lines.push(`## 追加指示\n${extras.join("\n")}`);
  return lines.join("\n\n");
}

function updatePreview() {
  const prompt = buildPrompt();
  $("promptPreview").textContent = prompt || "項目を入力すると、ここにプロンプトが表示されます。";
  $("charCount").textContent = `${prompt.length}文字`;
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const helper = document.createElement("textarea");
    helper.value = value;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    const copied = document.execCommand("copy");
    helper.remove();
    if (!copied) throw new Error("コピーできませんでした。生成文を選択してコピーしてください。");
  }
}

async function addGenre(event) {
  event.preventDefault();
  const name = safeName($("genreName").value);
  if (!name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) {
    setStatus("使用できるジャンル名を入力してください。", true); return;
  }
  const next = Math.max(0, ...state.genres.map(g => Number(g.name.match(/^\d+/)?.[0] || 0))) + 1;
  const folder = `${String(next).padStart(2, "0")}${name}`;
  try {
    await state.database.getDirectoryHandle(folder, { create: true });
    $("genreDialog").close();
    await refreshDatabase();
    $("genreSelect").value = folder;
    renderFolderSelect();
    renderHistory();
    setStatus(`${folder} を作成しました。`);
  } catch (error) { setStatus(`ジャンルを作成できませんでした：${error.message}`, true); }
}

async function addWorkFolder(event) {
  event.preventDefault();
  const genre = selectedGenre();
  if (!genre) { setStatus("先にジャンルを選択してください。", true); return; }
  const rawName = $("folderName").value.trim();
  const name = safeName(rawName);
  if (name !== rawName || !validWorkFolderName(name)) {
    setStatus("フォルダ名は「YYYYMMDD_作業内容」の形式で入力してください。", true); return;
  }
  if (genre.folders.some(folder => folder.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    setStatus("同じ名前の作業フォルダが既にあります。選択欄から指定してください。", true); return;
  }
  try {
    const workDirectory = await genre.handle.getDirectoryHandle(name, { create: true });
    await workDirectory.getDirectoryHandle("txt", { create: true });
    await workDirectory.getDirectoryHandle("json", { create: true });
    $("folderDialog").close();
    await refreshDatabase();
    $("folderSelect").value = name;
    setSaveButton("idle");
    renderHistory();
    setStatus(`${genre.name}／${name} を作成しました。`);
  } catch (error) { setStatus(`作業フォルダを作成できませんでした：${error.message}`, true); }
}

async function nextPromptFileName(textDirectory, metaDirectory) {
  const textNames = new Set();
  const metaNames = new Set();
  for await (const [name, handle] of textDirectory.entries()) if (handle.kind === "file") textNames.add(name.toLocaleLowerCase());
  for await (const [name, handle] of metaDirectory.entries()) if (handle.kind === "file") metaNames.add(name.toLocaleLowerCase());
  if (!textNames.has("プロンプト.txt") && !metaNames.has("プロンプト.meta.json")) return "プロンプト.txt";
  for (let number = 2; number < 10000; number++) {
    const candidate = `プロンプト_${String(number).padStart(2, "0")}.txt`;
    const metaCandidate = candidate.slice(0, -4) + ".meta.json";
    if (!textNames.has(candidate.toLocaleLowerCase()) && !metaNames.has(metaCandidate.toLocaleLowerCase())) return candidate;
  }
  throw new Error("保存できるファイル名を確保できませんでした。");
}

async function savePrompt() {
  if (state.saving) return;
  const genre = selectedGenre();
  const folder = selectedFolder();
  if (!genre || !folder) { setStatus("ジャンルと作業フォルダを選択してください。", true); return; }
  const prompt = buildPrompt();
  if (!prompt.trim() || !Object.values(state.values).some(v => typeof v === "string" && v.trim() || v === true)) {
    setStatus("保存する前に、少なくとも一つの入力項目を記入してください。", true); return;
  }
  const title = $("promptTitle").value.trim() || prompt.split("\n").find(line => line && !line.startsWith("##") && !line.startsWith("あなたは"))?.slice(0, 50) || "無題のプロンプト";
  const now = new Date();
  const id = makeId();
  const record = {
    version: 1, id, title, createdAt: now.toISOString(), role: state.role,
    fields: state.config.fields.map(field => ({ ...field, value: state.values[field.id] ?? (field.type === "checkbox" ? false : "") })),
    askQuestions: $("askQuestions").checked,
    citeSources: $("citeSources").checked
  };
  state.saving = true;
  clearTimeout(state.saveResetTimer);
  setSaveButton("saving");
  try {
    const textDirectory = await folder.handle.getDirectoryHandle("txt", { create: true });
    const metaDirectory = await folder.handle.getDirectoryHandle("json", { create: true });
    const fileName = await nextPromptFileName(textDirectory, metaDirectory);
    const metaFileName = fileName.slice(0, -4) + ".meta.json";
    await writeTextFile(textDirectory, fileName, prompt + "\n");
    await writeJson(metaDirectory, metaFileName, record);
    await refreshDatabase();
    setStatus(`「${title}」を ${genre.name}／${folder.name}／txt／${fileName} に保存しました。`);
    setSaveButton("saved");
    state.saveResetTimer = setTimeout(() => { state.saving = false; setSaveButton("idle"); }, 1500);
  } catch (error) {
    state.saving = false;
    setSaveButton("idle");
    setStatus(`保存を完了できませんでした：${error.message}。フォルダ内のファイルを確認してください。`, true);
  }
}

function renderHistory() {
  const list = $("historyList");
  list.replaceChildren();
  const search = $("historySearch").value.trim().toLocaleLowerCase();
  const genreName = $("genreSelect").value;
  const folderName = $("folderSelect").value;
  const inFolder = state.records.filter(record => record.genreName === genreName && record.folderName === folderName);
  const filtered = inFolder.filter(r => !search || `${r.title} ${r.prompt}`.toLocaleLowerCase().includes(search));
  $("historyCount").textContent = `${inFolder.length}件`;
  if (state.selectedRecord && filtered.some(r => r.id === state.selectedRecord.id)) {
    list.append(renderDetail(state.selectedRecord));
  }
  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = state.database ? "この作業フォルダに該当する履歴はありません。" : "保存先を選択すると履歴が表示されます。";
    list.append(empty);
  }
  for (const record of filtered) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-item";
    const title = document.createElement("strong");
    title.textContent = record.title;
    const meta = document.createElement("span");
    meta.className = "history-meta";
    meta.textContent = `${record.genreName}／${record.folderName || "直下"} ・ ${new Date(record.createdAt).toLocaleString("ja-JP")}`;
    const excerpt = document.createElement("p");
    excerpt.className = "history-excerpt";
    excerpt.textContent = record.prompt;
    button.append(title, meta, excerpt);
    button.addEventListener("click", () => { state.selectedRecord = record; renderHistory(); list.scrollTop = 0; });
    list.append(button);
  }
}

function renderDetail(record) {
  const detail = document.createElement("div");
  detail.className = "history-detail";
  const title = document.createElement("h3");
  title.textContent = record.title;
  const preview = document.createElement("pre");
  preview.textContent = record.prompt;
  const actions = document.createElement("div");
  actions.className = "detail-actions";
  for (const [text, handler, style] of [
    ["コピー", async () => { try { await copyText(record.prompt); setStatus("履歴のプロンプトをコピーしました。"); } catch (e) { setStatus(e.message, true); } }, "button-dark"],
    ["入力欄に戻す", () => restoreRecord(record), "button-light"],
    ["削除", () => deleteRecord(record), "button-light"]
  ]) {
    const button = document.createElement("button");
    button.type = "button"; button.className = `button ${style}`; button.textContent = text;
    button.addEventListener("click", handler); actions.append(button);
  }
  detail.append(title, preview, actions);
  return detail;
}

function restoreRecord(record) {
  state.role = state.config.roles.includes(record.role) ? record.role : state.config.roles[0];
  state.values = {};
  for (const field of record.fields || []) state.values[field.id] = field.value;
  $("askQuestions").checked = Boolean(record.askQuestions);
  $("citeSources").checked = Boolean(record.citeSources);
  $("promptTitle").value = record.title;
  $("genreSelect").value = record.genreName;
  renderFolderSelect(record.folderName);
  renderBuilder();
  document.querySelector(".builder").scrollIntoView({ behavior: "smooth" });
  setStatus("履歴の入力内容を戻しました。現在の項目構成にある項目が表示されます。直下の既存履歴は新しい作業フォルダを選んで保存してください。");
}

async function deleteRecord(record) {
  if (!confirm(`「${record.title}」を削除しますか？`)) return;
  try {
    if (!record.textDirectoryHandle) throw new Error("保存フォルダが見つかりません。");
    await record.textDirectoryHandle.removeEntry(record.fileName);
    if (record.metaFileName) {
      try { await record.metaDirectoryHandle.removeEntry(record.metaFileName); }
      catch (error) { if (error.name !== "NotFoundError") throw error; }
    }
    await refreshDatabase();
    setStatus("履歴を削除しました。");
  } catch (error) { setStatus(`削除できませんでした：${error.message}`, true); }
}

function openFieldDialog(id = null) {
  state.editingFieldId = id;
  const field = state.config.fields.find(f => f.id === id);
  $("fieldDialogHeading").textContent = field ? "項目を編集" : "項目を追加";
  $("fieldName").value = field?.label || "";
  $("fieldType").value = field?.type || "textarea";
  $("fieldPlaceholder").value = field?.placeholder || "";
  $("fieldDialog").showModal();
  $("fieldName").focus();
}

async function saveField(event) {
  event.preventDefault();
  const label = $("fieldName").value.trim();
  if (!label) return;
  const field = state.config.fields.find(f => f.id === state.editingFieldId);
  if (field) {
    field.label = label;
    field.type = $("fieldType").value;
    field.placeholder = $("fieldPlaceholder").value.trim();
  } else {
    state.config.fields.push({ id: makeId(), label, type: $("fieldType").value, placeholder: $("fieldPlaceholder").value.trim() });
  }
  try {
    await saveConfig();
    $("fieldDialog").close();
    renderBuilder();
    setStatus(`項目「${label}」を保存しました。`);
  } catch (error) { setStatus(`項目を保存できませんでした：${error.message}`, true); }
}

async function moveField(index, direction) {
  const next = index + direction;
  if (next < 0 || next >= state.config.fields.length) return;
  [state.config.fields[index], state.config.fields[next]] = [state.config.fields[next], state.config.fields[index]];
  try { await saveConfig(); renderBuilder(); } catch (error) { setStatus(`並べ替えを保存できませんでした：${error.message}`, true); }
}

async function deleteField(id) {
  const field = state.config.fields.find(f => f.id === id);
  if (!field || !confirm(`項目「${field.label}」を削除しますか？保存済み履歴の内容は残ります。`)) return;
  state.config.fields = state.config.fields.filter(f => f.id !== id);
  delete state.values[id];
  try { await saveConfig(); renderBuilder(); setStatus(`項目「${field.label}」を削除しました。`); }
  catch (error) { setStatus(`項目を削除できませんでした：${error.message}`, true); }
}

$("connectButton").addEventListener("click", connectDatabase);
$("genreSelect").addEventListener("change", () => {
  state.selectedRecord = null;
  renderFolderSelect();
  renderHistory();
});
$("folderSelect").addEventListener("change", () => {
  state.selectedRecord = null;
  setSaveButton("idle");
  renderHistory();
});
$("addGenreButton").addEventListener("click", () => { $("genreName").value = ""; $("genreDialog").showModal(); $("genreName").focus(); });
$("genreForm").addEventListener("submit", addGenre);
$("addFolderButton").addEventListener("click", () => {
  $("folderName").value = datePrefix();
  $("folderDialog").showModal();
  $("folderName").focus();
  $("folderName").setSelectionRange($("folderName").value.length, $("folderName").value.length);
});
$("folderForm").addEventListener("submit", addWorkFolder);
$("addFieldButton").addEventListener("click", () => openFieldDialog());
$("fieldForm").addEventListener("submit", saveField);
$("askQuestions").addEventListener("change", updatePreview);
$("citeSources").addEventListener("change", updatePreview);
$("copyButton").addEventListener("click", async () => {
  try { await copyText(buildPrompt()); setStatus("プロンプトをコピーしました。"); }
  catch (error) { setStatus(error.message, true); }
});
$("saveButton").addEventListener("click", savePrompt);
$("refreshButton").addEventListener("click", async () => {
  try { await refreshDatabase(); setStatus("テキストファイルから履歴を再読み込みしました。"); }
  catch (error) { setStatus(`再読み込みできませんでした：${error.message}`, true); }
});
$("historySearch").addEventListener("input", renderHistory);
document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => $(button.dataset.close).close()));
renderBuilder();
