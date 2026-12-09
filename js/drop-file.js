/**
 * Timesheet Extension - Drag & Drop
 *
 * Drop a .xdts / .csv from Explorer (or Finder) anywhere on the panel. While
 * dragging, a two-zone overlay shows where the file will go: the top 80% runs
 * Import (sync + two-pass keyframes), the bottom 20% opens Preview. The action
 * runs on drop; there is no chooser dialog. Only the first valid sheet of a
 * multi-file drop is used.
 *
 * Dropping a file onto a panel with no handlers would make Chromium navigate
 * away from it, so every file drag is preventDefault-ed; only drags that
 * contain Files are touched, which keeps text/link drags into cells working.
 *
 * The List modal owns folder scanning; this module is ad-hoc: it reads the
 * dropped File with FileReader and keeps nothing on disk or in localStorage.
 */

// dragenter/dragleave fire per element while moving inside the panel; this
// counter keeps the overlay visible until the pointer really leaves.
var dropDragDepth = 0;

// True while a dropped file is being read/imported, before isImportInProgress
// has had a chance to flip (read + sync happen first).
var dropActionBusy = false;

function setupDropFileHandlers() {
    document.addEventListener('dragenter', onDropDragEnter);
    document.addEventListener('dragover', onDropDragOver);
    document.addEventListener('dragleave', onDropDragLeave);
    document.addEventListener('drop', onDropDrop);
    document.addEventListener('dragend', function () {
        resetDropDrag();
    });
    // Leaving the panel/window mid-drag can skip the final dragleave.
    window.addEventListener('blur', function () {
        resetDropDrag();
    });
}

/** DataTransfer.types is a DOMStringList on CEP's Chromium; handle both shapes. */
function dropTransferHasFiles(dataTransfer) {
    if (!dataTransfer || !dataTransfer.types) return false;
    var types = dataTransfer.types;
    if (typeof types.contains === 'function') return types.contains('Files');
    for (var i = 0; i < types.length; i++) {
        if (types[i] === 'Files') return true;
    }
    return false;
}

function isAnyModalOpen() {
    return !!document.querySelector('.modal-overlay.open');
}

/**
 * Which zone contains clientY. The import zone is the top 80% of the overlay;
 * the preview zone is the bottom 20%. Pure so it can be unit-tested.
 */
function dropZoneFor(clientY, top, height) {
    var h = Number(height) || 0;
    if (h <= 0) return 'import';
    var y = Number(clientY) || 0;
    return (y - top) >= h * 0.8 ? 'preview' : 'import';
}

function dropZoneAt(clientY) {
    var y = Number(clientY) || 0;
    var previewZone = document.getElementById('dropZonePreview');
    if (previewZone && previewZone.getBoundingClientRect) {
        var previewRect = previewZone.getBoundingClientRect();
        if (previewRect.height > 0) return y >= previewRect.top ? 'preview' : 'import';
    }

    var overlay = document.getElementById('dropOverlay');
    if (overlay && overlay.getBoundingClientRect) {
        var rect = overlay.getBoundingClientRect();
        if (rect.height > 0) return dropZoneFor(y, rect.top, rect.height);
    }

    return dropZoneFor(y, 0, window.innerHeight);
}

/** The first dropped file that is a timing sheet (.xdts / .csv), or null. */
function firstSheetFile(files) {
    if (!files || !files.length) return null;
    for (var i = 0; i < files.length; i++) {
        if (files[i] && isTimingSheetName(files[i].name)) return files[i];
    }
    return null;
}

function setDropZoneActive(zone) {
    var importZone = document.getElementById('dropZoneImport');
    var previewZone = document.getElementById('dropZonePreview');
    if (importZone) importZone.classList.toggle('active', zone === 'import');
    if (previewZone) previewZone.classList.toggle('active', zone === 'preview');
}

function setDropOverlayVisible(visible) {
    var overlay = document.getElementById('dropOverlay');
    if (!overlay) return;
    overlay.classList.toggle('open', !!visible);
    if (!visible) setDropZoneActive('');
}

function resetDropDrag() {
    dropDragDepth = 0;
    setDropOverlayVisible(false);
}

function onDropDragEnter(e) {
    if (!dropTransferHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dropDragDepth++;
    if (!isAnyModalOpen()) {
        setDropOverlayVisible(true);
        // Default to Import; dragover refines this from the pointer position.
        setDropZoneActive('import');
    }
}

function onDropDragOver(e) {
    if (!dropTransferHasFiles(e.dataTransfer)) return;
    // Always cancel the default: otherwise the panel navigates to the file.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';

    if (isAnyModalOpen()) {
        setDropOverlayVisible(false);
        return;
    }

    setDropOverlayVisible(true);
    setDropZoneActive(dropZoneAt(e.clientY));
}

function onDropDragLeave() {
    // No types check here: some Chromium builds clear dataTransfer.types on
    // dragleave, and a missed decrement would leave the overlay stuck on.
    dropDragDepth = Math.max(0, dropDragDepth - 1);
    if (dropDragDepth === 0) setDropOverlayVisible(false);
}

function onDropDrop(e) {
    if (!dropTransferHasFiles(e.dataTransfer)) return;
    e.preventDefault();

    var zone = dropZoneAt(e.clientY);
    resetDropDrag();

    if (isAnyModalOpen()) {
        updateStatus('Close the open dialog before dropping a file');
        return;
    }
    if (isImportInProgress) {
        updateStatus('Import already running...');
        return;
    }
    if (dropActionBusy) {
        updateStatus('A dropped file is still being processed...');
        return;
    }

    var file = firstSheetFile(e.dataTransfer.files);
    if (!file) {
        updateStatus('Error: drop a .xdts or .csv sheet');
        return;
    }
    if (!file.size) {
        updateStatus('Error: the dropped file is empty (folders are not supported)');
        return;
    }

    if (zone === 'preview') {
        runDropPreview(file);
    } else {
        runDropImport(file);
    }
}

/** Read a dropped file and open the shared Preview modal. */
function runDropPreview(file) {
    dropActionBusy = true;
    readFileAsText(file, function (content) {
        dropActionBusy = false;
        previewFromContent(file.name, content);
    }, function (message) {
        dropActionBusy = false;
        updateStatus('Error: ' + message);
    });
}

/** Sync the selection, then run the same two-pass import as the toolbar/List. */
function runDropImport(file) {
    dropActionBusy = true;
    updateStatus('Reading ' + file.name + '...');

    readFileAsText(file, function (content) {
        updateStatus('Syncing layers...');

        syncLayers(function (ok, reason) {
            if (!ok) {
                dropActionBusy = false;
                updateStatus(reason || 'Error: could not sync the selected layers');
                return;
            }

            updateStatus('Importing ' + file.name + '...');
            importFromContent(file.name, content, function (message) {
                dropActionBusy = false;
                updateStatus(message);
            });
        });
    }, function (message) {
        dropActionBusy = false;
        updateStatus('Error: ' + message);
    });
}
