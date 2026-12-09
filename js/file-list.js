/**
 * Timesheet Extension - File List
 *
 * The "List" toolbar button opens a modal that scans a folder (recursively)
 * for .xdts / .csv timing sheets, so any file can be previewed or imported in
 * one click. The chosen folder and the last scan result are cached in
 * localStorage: reopening the panel shows the list instantly, `Rescan`
 * refreshes it, and `Change Folder` picks a new root.
 *
 * Folder picking uses the Windows folder picker through the CEP fs API; when
 * that API is missing, Chromium's native folder picker is used as a
 * session-only fallback. Scanning and reading live in the host
 * (scanSheetFolder / readSheetFileText) because a browser file input can hand
 * over files but never a folder path.
 *
 * The list is rendered as a collapsible file tree built from each entry's
 * relative path. Rows show only the file name plus Preview/Import actions;
 * size, timestamps and the folder path are deliberately not shown.
 *
 * Preview is a stack of two overlays in one place only: the list is hidden
 * while the preview modal is shown (both share a z-index and the list is later
 * in the DOM), then reopened on preview close with the same row focused.
 */

var FILE_LIST_STORAGE_KEY = 'timesheet.fileList.v1';

// { folder, files: [{ name, path, rel, size, modified }], scannedAt, error }
var fileListState = null;
var fileListScanning = false;

// Folder keys ("sub/dir/") the user collapsed, kept for this panel session.
var fileListCollapsed = Object.create(null);

// Row that was last opened in Preview, so the list reopens on the same row.
var fileListLastPreviewPath = '';

// Fallback mode: when the CEP fs API is unavailable, the folder is picked with
// Chromium's native folder picker (<input webkitdirectory>) and files are read
// with FileReader. A browser folder pick never exposes an absolute path, so
// this mode is session-only (no cache, Rescan re-opens the picker).
var fileListFallbackMode = false;
var fileListFallbackFiles = {};

function setupFileListHandlers() {
    var listBtn = document.getElementById('listBtn');
    if (listBtn) listBtn.addEventListener('click', openFileList);

    var closeBtn = document.getElementById('fileListClose');
    if (closeBtn) closeBtn.addEventListener('click', closeFileListModal);

    var modal = document.getElementById('fileListModal');
    if (modal) {
        modal.addEventListener('click', function (e) {
            if (e.target === this) closeFileListModal();
        });
    }

    var changeBtn = document.getElementById('fileListChangeFolderBtn');
    if (changeBtn) changeBtn.addEventListener('click', pickFileListFolder);

    var rescanBtn = document.getElementById('fileListRescanBtn');
    if (rescanBtn) rescanBtn.addEventListener('click', scanFileListFolder);

    // Delegated: rows are rebuilt on every scan, so no per-row listeners.
    // The file name is a plain label; Preview/Import are explicit buttons and
    // folder rows toggle their children.
    var body = document.getElementById('fileListBody');
    if (body) {
        body.addEventListener('click', function (e) {
            var folderBtn = e.target.closest('.file-folder-toggle');
            if (folderBtn) {
                toggleFileFolder(folderBtn);
                return;
            }
            var importBtn = e.target.closest('.file-row-import');
            if (importBtn) {
                importFileListEntry(importBtn.dataset.path);
                return;
            }
            var previewBtn = e.target.closest('.file-row-preview');
            if (previewBtn) openFileListPreview(previewBtn.dataset.path);
        });
    }
}

/**
 * Entry point for the "List" button: open the modal, then either render the
 * cached scan or (first run) ask for a folder.
 */
function openFileList() {
    var modal = document.getElementById('fileListModal');
    if (!modal) return;

    if (!fileListState) fileListState = loadFileListCache();

    renderFileList();
    modal.classList.add('open');
    moveFocusIn(modal);

    updateFileListHeader();
    if (!(fileListState && fileListState.folder)) pickFileListFolder();
}

function closeFileListModal() {
    var modal = document.getElementById('fileListModal');
    if (modal) modal.classList.remove('open');
    returnFocus(getLastFocused());
}

/**
 * Ask for the folder to scan (starting at the remembered one when the CEP
 * picker is available) and scan it. An empty result means the user cancelled:
 * the previous folder/list stays untouched.
 */
function pickFileListFolder() {
    if (fileListScanning) return;

    var startPath = (fileListState && fileListState.folder) || '';
    pickFolderPath(startPath, function (path) {
        if (path === null) {
            // No CEP fs API: fall back to Chromium's native folder picker so the
            // user still gets a real Windows dialog, not a ScriptUI one.
            pickFolderWithBrowser();
            return;
        }
        if (!path) {
            if (!(fileListState && fileListState.folder)) {
                renderFileList();
            }
            return;
        }
        fileListFallbackMode = false;
        fileListFallbackFiles = {};
        fileListCollapsed = Object.create(null);
        fileListState = { folder: path, files: [], scannedAt: 0, error: '', truncated: false };
        renderFileList();
        saveFileListCache();
        scanFileListFolder();
    });
}

/**
 * Windows folder picker via the CEP fs API. `chooseDirectory` is true so only
 * folders can be selected; if a CEP build ignores that flag and hands back a
 * sheet path, the folder is derived from it. Falls back to Chromium's native
 * folder picker when the CEP fs API is missing.
 */
function pickFolderPath(startPath, callback) {
    var fsApi = (window.cep && window.cep.fs) || null;
    var start = startPath || '';

    try {
        if (fsApi && typeof fsApi.showOpenDialog === 'function') {
            var result = fsApi.showOpenDialog(false, true, 'Select a folder to list', start, '');
            if (result && result.err === 0 && result.data && result.data.length) {
                callback(folderFromPicker(result.data[0]));
            } else {
                callback('');
            }
            return;
        }
        if (fsApi && typeof fsApi.showOpenDialogEx === 'function') {
            var legacy = fsApi.showOpenDialogEx(false, true, 'Select a folder to list', start, '');
            if (legacy && legacy.err === 0 && legacy.data && legacy.data.length) {
                callback(folderFromPicker(legacy.data[0]));
            } else {
                callback('');
            }
            return;
        }
    } catch (e) {
        // Fall through to the unavailable case below.
    }

    callback(null);
}

/**
 * The picker should return a folder, but a few CEP builds ignore
 * chooseDirectory: if the result is a sheet path, use its folder instead.
 */
function folderFromPicker(pickedPath) {
    var p = String(pickedPath || '');
    if (/\.(xdts|csv)$/i.test(p)) return folderOfPath(p);
    return p;
}

/** "D:\\sheets\\shot01.xdts" -> "D:\\sheets"; "D:\\shot.xdts" -> "D:\\". */
function folderOfPath(filePath) {
    var p = String(filePath || '');
    var cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    if (cut <= 0) return '';
    var folder = p.substring(0, cut);
    if (/^[A-Za-z]:$/.test(folder)) folder += '\\';
    return folder;
}

/**
 * Native folder picker fallback for hosts whose CEP fs API is missing. The
 * browser's folder input opens Chromium's Windows folder dialog; the picked
 * File objects are kept in memory because no absolute folder path is exposed,
 * so this mode cannot be cached or rescanned by path.
 */
function pickFolderWithBrowser() {
    var input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.webkitdirectory = true;
    input.onchange = function (e) {
        var files = e.target.files;
        if (!files || !files.length) return;
        useBrowserFolderFiles(files);
    };
    input.click();
}

/** Build the list from a browser folder pick (fallback mode). */
function useBrowserFolderFiles(files) {
    var browserFiles = Object.create(null);
    var entries = [];
    var folderName = '';

    for (var i = 0; i < files.length; i++) {
        var file = files[i];
        var rel = file.webkitRelativePath || file.name;
        var parts = rel.split('/');
        if (parts.length < 2) continue;
        if (!folderName) folderName = parts[0];
        if (!isTimingSheetName(file.name)) continue;

        var innerRel = rel.substring(parts[0].length + 1);
        browserFiles[innerRel] = file;
        entries.push({
            name: file.name,
            path: innerRel,
            rel: innerRel,
            size: file.size,
            modified: file.lastModified || 0
        });
    }

    if (!folderName) return;

    entries.sort(function (a, b) {
        if (b.modified !== a.modified) return b.modified - a.modified;
        if (a.rel < b.rel) return -1;
        if (a.rel > b.rel) return 1;
        return 0;
    });

    fileListFallbackMode = true;
    fileListFallbackFiles = browserFiles;
    fileListCollapsed = Object.create(null);
    fileListState = {
        folder: folderName,
        files: entries,
        scannedAt: Date.now(),
        error: '',
        truncated: false
    };

    // File handles cannot be restored after a reload, so never persist this.
    try { localStorage.removeItem(FILE_LIST_STORAGE_KEY); } catch (e) { /* ignore */ }

    renderFileList();
}

/**
 * Scan the remembered folder in the host and cache the result. The host caps
 * depth/files, so `truncated` in the reply is surfaced in the info line.
 */
function scanFileListFolder() {
    if (fileListFallbackMode) {
        // No folder path in fallback mode: picking the folder again is the scan.
        pickFolderWithBrowser();
        return;
    }
    if (!fileListState || !fileListState.folder) {
        pickFileListFolder();
        return;
    }
    if (fileListScanning) return;

    fileListScanning = true;
    setFileListBusy(true);

    evalHost('scanSheetFolder', [fileListState.folder], function (result) {
        fileListScanning = false;
        setFileListBusy(false);

        var data;
        try {
            data = JSON.parse(result);
        } catch (e) {
            data = { error: String(result) };
        }

        if (!data || data.error) {
            fileListState.files = [];
            fileListState.error = (data && data.error) ? data.error : 'scan failed';
            fileListState.truncated = false;
            saveFileListCache();
            renderFileList();
            return;
        }

        fileListState.folder = data.folder || fileListState.folder;
        fileListState.files = data.files || [];
        fileListState.scannedAt = Date.now();
        fileListState.error = '';
        fileListState.truncated = !!data.truncated;
        saveFileListCache();
        renderFileList();
    });
}

function renderFileList() {
    var body = document.getElementById('fileListBody');
    if (!body) return;

    updateFileListHeader();
    body.innerHTML = '';

    var hasFolder = !!(fileListState && fileListState.folder);
    if (!hasFolder) {
        body.appendChild(fileListMessage('No folder selected. Use "Change Folder" to pick one.'));
        return;
    }

    if (fileListState.error) {
        body.appendChild(fileListMessage(
            'Error: ' + fileListState.error + ' Use Rescan to try again.', true));
        return;
    }

    var files = fileListState.files || [];
    if (!files.length) {
        body.appendChild(fileListMessage('No .xdts or .csv files found in this folder.'));
        return;
    }

    appendTreeLevel(buildFileTree(files), body);
}

/** Header line: "FILES · sheets (12)" — folder name only, never the full path. */
function updateFileListHeader() {
    var title = document.getElementById('fileListTitle');
    var changeBtn = document.getElementById('fileListChangeFolderBtn');

    if (!fileListState || !fileListState.folder) {
        if (title) {
            title.textContent = 'Files';
            title.title = '';
        }
        if (changeBtn) changeBtn.title = 'Choose the folder you want to list';
        return;
    }

    var files = fileListState.files || [];
    var count = files.length + ' file' + (files.length === 1 ? '' : 's');
    var text = 'Files · ' + folderDisplayName(fileListState.folder) + ' (' + count + ')';
    if (fileListState.truncated) text += ' · limit reached';
    if (fileListFallbackMode) text += ' · session';

    if (title) {
        title.textContent = text;
        title.title = fileListState.folder;
    }
    if (changeBtn) changeBtn.title = 'Change folder (current: ' + fileListState.folder + ')';
}

/** "D:\\sheets\\shot01" -> "shot01"; a drive root keeps its letter. */
function folderDisplayName(path) {
    var p = String(path || '').replace(/[\\/]+$/, '');
    var cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    return cut >= 0 ? p.substring(cut + 1) : p;
}

function buildFileListRow(file) {
    var li = document.createElement('li');
    li.className = 'file-row';
    li.dataset.path = file.path;

    var nameEl = document.createElement('span');
    nameEl.className = 'file-row-name';
    nameEl.textContent = file.name || file.rel || '';
    nameEl.title = file.rel || file.name || '';

    var statusEl = document.createElement('span');
    statusEl.className = 'file-row-status';

    var previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-ghost file-row-preview';
    previewBtn.dataset.path = file.path;
    previewBtn.textContent = 'Preview';
    previewBtn.title = 'Preview ' + (file.rel || file.name);

    var importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'btn btn-ghost file-row-import';
    importBtn.dataset.path = file.path;
    importBtn.textContent = 'Import';
    importBtn.title = 'Import ' + (file.rel || file.name);

    li.appendChild(nameEl);
    li.appendChild(statusEl);
    li.appendChild(previewBtn);
    li.appendChild(importBtn);
    return li;
}

function fileListMessage(text, isError) {
    var li = document.createElement('li');
    li.className = 'filelist-empty' + (isError ? ' error' : '');
    li.textContent = text;
    return li;
}

/**
 * Turn the flat scan result into a folder tree. A layer is
 * { folders: [{ name, key, node }], files: [...] } with both lists sorted
 * naturally. Rendering shows this level's files before its subfolders.
 */
function buildFileTree(files) {
    var root = { folders: Object.create(null), files: [] };

    files.forEach(function (file) {
        var rel = String(file.rel || file.name || '');
        var parts = rel.split('/');
        parts.pop(); // the file name itself

        var node = root;
        var key = '';
        for (var i = 0; i < parts.length; i++) {
            var part = parts[i];
            if (!part) continue;
            key += part + '/';
            if (!node.folders[part]) {
                node.folders[part] = { folders: Object.create(null), files: [], key: key };
            }
            node = node.folders[part];
        }
        node.files.push(file);
    });

    return sortFileTree(root);
}

function sortFileTree(node) {
    var folders = Object.keys(node.folders).sort(fileListNaturalCompare).map(function (name) {
        var child = node.folders[name];
        return { name: name, key: child.key, node: sortFileTree(child) };
    });

    var files = node.files.slice().sort(function (a, b) {
        return fileListNaturalCompare(a.name || a.rel, b.name || b.rel);
    });

    return { folders: folders, files: files };
}

/** "shot2" before "shot10": compare digit runs numerically. */
function fileListNaturalCompare(a, b) {
    var ax = String(a).toLowerCase().match(/\d+|\D+/g) || [];
    var bx = String(b).toLowerCase().match(/\d+|\D+/g) || [];
    var i;

    for (i = 0; i < ax.length && i < bx.length; i++) {
        if (ax[i] === bx[i]) continue;
        var an = /^\d+$/.test(ax[i]);
        var bn = /^\d+$/.test(bx[i]);
        if (an && bn) {
            var diff = parseInt(ax[i], 10) - parseInt(bx[i], 10);
            if (diff !== 0) return diff;
            continue;
        }
        return ax[i] < bx[i] ? -1 : 1;
    }

    if (ax.length === bx.length) return 0;
    return ax.length < bx.length ? -1 : 1;
}

function appendTreeLevel(node, parent) {
    // Files in this folder come first; subfolders follow.
    node.files.forEach(function (file) {
        parent.appendChild(buildFileListRow(file));
    });

    node.folders.forEach(function (folder) {
        var li = document.createElement('li');
        li.className = 'file-tree-folder';
        li.dataset.key = folder.key;

        var collapsed = !!fileListCollapsed[folder.key];
        if (collapsed) li.classList.add('collapsed');

        var toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'file-folder-toggle';
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');

        var chevron = document.createElement('span');
        chevron.className = 'file-folder-chevron';
        chevron.setAttribute('aria-hidden', 'true');

        var name = document.createElement('span');
        name.className = 'file-folder-name';
        name.textContent = folder.name;

        toggle.appendChild(chevron);
        toggle.appendChild(name);
        li.appendChild(toggle);

        var children = document.createElement('ul');
        children.className = 'file-tree-children';
        appendTreeLevel(folder.node, children);
        li.appendChild(children);

        parent.appendChild(li);
    });
}

function toggleFileFolder(toggle) {
    var row = toggle.closest ? toggle.closest('.file-tree-folder') : null;
    if (!row) return;

    var key = row.dataset.key || '';
    var expanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
    row.classList.toggle('collapsed', expanded);

    if (expanded) {
        fileListCollapsed[key] = true;
    } else {
        delete fileListCollapsed[key];
    }
}

function fileListRowFor(path) {
    var body = document.getElementById('fileListBody');
    if (!body) return null;
    // Compare dataset values instead of using an attribute selector: paths can
    // contain quotes/spaces/Thai characters that would need selector escaping.
    var rows = body.querySelectorAll('.file-row');
    for (var i = 0; i < rows.length; i++) {
        if (rows[i].dataset.path === path) return rows[i];
    }
    return null;
}

/**
 * Load one file's text and hand it to onLoaded(entry, content). On failure the
 * row is marked stale (the file likely moved since the scan) and the info line
 * explains what happened; the list stays open.
 */
function readFileListEntry(filePath, onLoaded) {
    var entry = null;
    var files = (fileListState && fileListState.files) || [];
    for (var i = 0; i < files.length; i++) {
        if (files[i].path === filePath) {
            entry = files[i];
            break;
        }
    }
    if (!entry) return;

    // Fallback mode: the picked File object is still in memory.
    var browserFile = Object.prototype.hasOwnProperty.call(fileListFallbackFiles, entry.path)
        ? fileListFallbackFiles[entry.path]
        : null;
    if (browserFile) {
        var reader = new FileReader();
        reader.onload = function (ev) {
            onLoaded(entry, ev.target.result);
        };
        reader.onerror = function () {
            markFileListRowStale(filePath);
        };
        reader.readAsText(browserFile, 'UTF-8');
        return;
    }

    evalHost('readSheetFileText', [entry.path], function (result) {
        var data;
        try {
            data = JSON.parse(result);
        } catch (e) {
            data = null;
        }
        if (!data || !data.ok) {
            markFileListRowStale(filePath);
            return;
        }
        onLoaded(entry, data.content);
    });
}

function openFileListPreview(filePath) {
    readFileListEntry(filePath, function (entry, content) {
        fileListLastPreviewPath = filePath;
        // Third argument: this preview came from the list, so previewFromContent
        // hides the list (it would cover the preview overlay) and
        // closePreviewModal reopens it when the preview closes.
        var error = previewFromContent(entry.rel || entry.name, content, true);
        if (error) {
            setFileListRowStatus(filePath, 'Invalid', 'stale');
        }
    });
}

/** Hide the list without restoring focus (while Preview is on screen). */
function hideFileListModal() {
    var modal = document.getElementById('fileListModal');
    if (modal) modal.classList.remove('open');
}

/**
 * Reopen the list after a preview launched from it, focusing the Preview
 * button of the row that was opened.
 */
function reopenFileListModal() {
    var modal = document.getElementById('fileListModal');
    if (!modal) return;
    modal.classList.add('open');
    updateFileListHeader();
    moveFocusIn(modal);
    var row = fileListRowFor(fileListLastPreviewPath);
    var previewBtn = row ? row.querySelector('.file-row-preview') : null;
    if (previewBtn) previewBtn.focus();
}

function importFileListEntry(filePath) {
    if (isImportInProgress) {
        setFileListRowStatus(filePath, 'Wait', '');
        // Do not leave a stale badge behind once the other import finishes.
        setTimeout(function () {
            var row = fileListRowFor(filePath);
            var statusEl = row ? row.querySelector('.file-row-status') : null;
            if (statusEl && statusEl.textContent === 'Wait') statusEl.textContent = '';
        }, 1500);
        return;
    }

    readFileListEntry(filePath, function (entry, content) {
        setFileListRowImporting(filePath, true);

        // Sync first so the import targets the current selection, like the
        // Import button. Sequenced properly (callback) instead of firing
        // syncLayers() and importing immediately, so an import can never run
        // against a stale/empty compInfo.
        syncLayers(function (ok, reason) {
            if (!ok) {
                setFileListRowImporting(filePath, false);
                setFileListRowStatus(filePath, 'Failed', 'stale');
                return;
            }

            importFromContent(entry.rel || entry.name, content, function (message) {
                setFileListRowImporting(filePath, false);
                setFileListRowStatusFromMessage(filePath, message);
            });
        });
    });
}

function setFileListRowImporting(path, busy) {
    var row = fileListRowFor(path);
    if (!row) return;
    row.classList.toggle('importing', busy);

    var importBtn = row.querySelector('.file-row-import');
    if (importBtn) {
        importBtn.disabled = busy;
        importBtn.textContent = busy ? 'Importing...' : 'Import';
    }

    // The two-pass import must finish before another action starts.
    var previewBtn = row.querySelector('.file-row-preview');
    if (previewBtn) previewBtn.disabled = busy;
}

function setFileListRowStatus(path, text, className) {
    var row = fileListRowFor(path);
    if (!row) return;
    var statusEl = row.querySelector('.file-row-status');
    if (statusEl) statusEl.textContent = text || '';
    row.classList.remove('stale');
    row.classList.remove('imported');
    if (className) row.classList.add(className);
}

/** Map the import result message to a short row badge. */
function setFileListRowStatusFromMessage(path, message) {
    var text = String(message || '');
    if (text.indexOf('keyframes imported') !== -1) {
        setFileListRowStatus(path, 'Imported', 'imported');
    } else {
        setFileListRowStatus(path, 'Failed', 'stale');
    }
}

function markFileListRowStale(path, label) {
    setFileListRowStatus(path, label || 'Not found', 'stale');
}

function setFileListBusy(busy) {
    ['fileListRescanBtn', 'fileListChangeFolderBtn'].forEach(function (id) {
        var btn = document.getElementById(id);
        if (!btn) return;
        btn.disabled = busy;
        if (id === 'fileListRescanBtn') btn.textContent = busy ? 'Scanning...' : 'Rescan';
    });
}

/**
 * Restore the cached folder + scan (survives panel reloads). A corrupt or
 * outdated cache is discarded rather than throwing.
 */
function loadFileListCache() {
    try {
        var raw = localStorage.getItem(FILE_LIST_STORAGE_KEY);
        if (!raw) return null;
        var data = JSON.parse(raw);
        if (!data || typeof data.folder !== 'string' || !data.folder) return null;
        return {
            folder: data.folder,
            files: Array.isArray(data.files) ? data.files : [],
            scannedAt: typeof data.scannedAt === 'number' ? data.scannedAt : 0,
            truncated: !!data.truncated
        };
    } catch (e) {
        return null;
    }
}

function saveFileListCache() {
    if (!fileListState || fileListFallbackMode) return;
    try {
        localStorage.setItem(FILE_LIST_STORAGE_KEY, JSON.stringify({
            folder: fileListState.folder,
            files: fileListState.files,
            scannedAt: fileListState.scannedAt,
            truncated: !!fileListState.truncated
        }));
    } catch (e) {
        // Quota/unavailable: the list still works for this session.
    }
}
