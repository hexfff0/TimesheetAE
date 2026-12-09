// WARNING: This file is GENERATED from host/hostscript.jsx by build/host-bundle.js.
// Do not edit it directly — edit host/hostscript.jsx and run `npm run dev:build`.

var HOST_FUNCS = `
/**
 * Timesheet Extension - Host Script
 *
 * This is the CANONICAL source of the ExtendScript that runs inside After
 * Effects. js/host-funcs.js is generated from this file by build/host-bundle.js
 * (see "npm run dev:build"). Never edit the generated file directly.
 *
 * ExtendScript (ES3) constraints apply: var only, no template literals,
 * no let/const, no arrow functions.
 *
 * Conventions (do not "fix" without verifying in AE):
 * - Layer lookup is always index-first, then name fallback (findLayer).
 * - Frame indices are intentionally inconsistent per function; see the
 *   comments on addTimeRemapKeyframe (0-based frame) vs
 *   addTimeRemapKeyframe_Import (1-based frame). Keyframe VALUES are always
 *   1-based and converted via (value - 1) / sourceFps.
 * - Every mutating operation runs inside beginUndoGroup/endUndoGroup.
 * - AE quirks are preserved on purpose: enabling time remap auto-creates two
 *   keyframes (we keep the first), and deleting the last keyframe would
 *   auto-disable time remap (so we park a placeholder keyframe instead).
 */

/**
 * Resolve a layer by index first, then by name, exactly as the original call
 * sites did (index wins when it resolves; the name loop is the fallback).
 * Returns the Layer or null.
 */
function findLayer(comp, layerIndex, layerName) {
    var layer = null;
    if (layerIndex !== undefined && layerIndex > 0) {
        layer = comp.layer(layerIndex);
    }
    if (!layer && layerName !== undefined && layerName !== null) {
        for (var i = 1; i <= comp.numLayers; i++) {
            if (comp.layer(i).name === layerName) {
                return comp.layer(i);
            }
        }
    }
    return layer;
}

/**
 * Return the frame rate of a layer's source (footage conform rate, nested comp
 * rate, or the comp rate as a last resort). Used to convert keyframe values.
 */
function sourceFrameRate(layer, fallbackFps) {
    var sourceItem = layer.source;
    if (sourceItem && sourceItem instanceof FootageItem) {
        return sourceItem.mainSource.conformFrameRate || fallbackFps;
    }
    if (sourceItem && sourceItem instanceof CompItem) {
        return sourceItem.frameRate;
    }
    return fallbackFps;
}

/**
 * Return the active composition, or null when the active item is not a comp.
 * Every host function guards with this check before doing any work.
 */
function activeComp() {
    var comp = app.project.activeItem;
    if (comp && comp instanceof CompItem) {
        return comp;
    }
    return null;
}

/**
 * Find the keyframe index on prop whose time is within 1/1000s of compTime,
 * or -1 when no keyframe sits at that time.
 */
function keyIndexAtTime(prop, compTime) {
    for (var i = 1; i <= prop.numKeys; i++) {
        if (Math.abs(prop.keyTime(i) - compTime) < 0.001) {
            return i;
        }
    }
    return -1;
}

/**
 * Set interpolation on the given keyframe index. Defaults to LINEAR; HOLD is
 * applied only when keyframeType is "hold". No-op when keyIndex is invalid.
 */
function setKeyframeInterpolation(prop, keyIndex, keyframeType) {
    if (keyIndex === -1) return;
    if (keyframeType === "hold") {
        prop.setInterpolationTypeAtKey(keyIndex,
            KeyframeInterpolationType.LINEAR,
            KeyframeInterpolationType.HOLD);
    } else {
        prop.setInterpolationTypeAtKey(keyIndex,
            KeyframeInterpolationType.LINEAR,
            KeyframeInterpolationType.LINEAR);
    }
}

/**
 * Copy plain text to the system clipboard from the host process.
 *
 * After Effects ignores clipboard text written by a CEP panel's Chromium
 * (Adobe-CEP/CEP-Resources#186): the text is on the clipboard and pastes into
 * Notepad, but AE's own paste commands do not see it. Writing the payload to a
 * temp file and letting a native tool put it on the clipboard produces the
 * normal UnicodeText/Text formats, which AE accepts. The payload is pure ASCII,
 * so writing it in binary mode keeps tabs, CR and LF bytes exact.
 *
 * @param {string} text  keyframe payload to copy
 * @return {string} "OK" on success, otherwise "Error: ..."
 */
function copyTextToClipboard(text) {
    var tmpPath = "";
    var statusPath = "";
    try {
        var stamp = new Date().getTime() + "_" + Math.floor(Math.random() * 1000000);
        tmpPath = Folder.temp.fsName + "/TimesheetClipboard_" + stamp + ".txt";
        statusPath = tmpPath + ".status";

        var payloadFile = new File(tmpPath);
        payloadFile.encoding = "BINARY";
        if (!payloadFile.open("w")) {
            return "Error: Cannot write clipboard temp file";
        }
        payloadFile.write(String(text));
        payloadFile.close();

        var sq = String.fromCharCode(39);
        if ($.os.indexOf("Windows") !== -1) {
            // Build quotes via fromCharCode so the generated HOST_FUNCS
            // template literal (which decodes backslash escapes) cannot corrupt
            // the script. Single-quote the paths so spaces do not split the
            // PowerShell -Command value; PowerShell escapes ' by doubling it.
            //
            // Do not trust system.callSystem's stdout for success: on some AE
            // builds it comes back empty even though PowerShell ran. Instead
            // PowerShell reads the clipboard back and writes an explicit status
            // file, which the host can read deterministically.
            var quotedPath = tmpPath.replace(/'/g, sq + sq);
            var quotedStatus = statusPath.replace(/'/g, sq + sq);
            var cmd = 'cmd.exe /c powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command ' +
                '"$t = [System.IO.File]::ReadAllText(' + sq + quotedPath + sq + ', [System.Text.Encoding]::ASCII); ' +
                'Set-Clipboard -Value $t; ' +
                '$r = Get-Clipboard -Raw; ' +
                'if ($r -ceq $t) { [System.IO.File]::WriteAllText(' + sq + quotedStatus + sq + ', ' + sq + 'OK' + sq + ', [System.Text.Encoding]::ASCII) } ' +
                'else { [System.IO.File]::WriteAllText(' + sq + quotedStatus + sq + ', ' + sq + 'ERROR' + sq + ', [System.Text.Encoding]::ASCII) }"';
            var result = system.callSystem(cmd);

            var status = "";
            var statusFile = new File(statusPath);
            if (statusFile.exists) {
                statusFile.encoding = "ASCII";
                if (statusFile.open("r")) {
                    status = String(statusFile.read());
                    statusFile.close();
                }
                statusFile.remove();
            }
            if (status !== "OK") {
                var detail = status ? " (" + status + ")" : "";
                var raw = String(result);
                if (raw.length > 160) raw = raw.substring(0, 160);
                return "Error: Clipboard command failed" + detail +
                    (raw ? " [result: " + raw + "]" : "");
            }
        } else {
            // macOS: pbcopy reads the exact bytes from the temp file.
            var backslash = String.fromCharCode(92);
            var escapedPath = tmpPath.split(sq).join(sq + backslash + sq + sq);
            system.callSystem("cat '" + escapedPath + "' | pbcopy");
        }

        return "OK";
    } catch (e) {
        return "Error: " + e.toString();
    } finally {
        if (tmpPath) {
            var tmpFile = new File(tmpPath);
            if (tmpFile.exists) tmpFile.remove();
        }
        if (statusPath) {
            var statusTmp = new File(statusPath);
            if (statusTmp.exists) statusTmp.remove();
        }
    }
}

// Get information about selected layers
function getSelectedLayersInfo() {
    try {
        var comp = activeComp();

        if (!comp) {
            return JSON.stringify({ error: "No active composition" });
        }

        var selectedLayers = comp.selectedLayers;

        if (selectedLayers.length === 0) {
            return JSON.stringify({ error: "No layers selected" });
        }

        // Sort layers by index (bottom to top)
        var sortedLayers = [];
        for (var i = 0; i < selectedLayers.length; i++) {
            sortedLayers.push(selectedLayers[i]);
        }

        sortedLayers.sort(function (a, b) {
            return b.index - a.index; // Reverse sort (bottom first)
        });

        var layersInfo = [];
        for (var s = 0; s < sortedLayers.length; s++) {
            var layer = sortedLayers[s];
            layersInfo.push({
                name: layer.name,
                index: layer.index,
                inPoint: layer.inPoint,
                outPoint: layer.outPoint,
                hasTimeRemap: layer.timeRemapEnabled
            });
        }

        var result = {
            compName: comp.name,
            fps: comp.frameRate,
            duration: comp.duration * comp.frameRate, // Total frames
            layers: layersInfo
        };

        return JSON.stringify(result);

    } catch (e) {
        return JSON.stringify({ error: e.toString() });
    }
}

/**
 * Active comp timing/size metadata without requiring a layer selection.
 * Used by the Cam fields: double-clicking the Cam label fills the camera
 * width/height from the current composition.
 */
function getActiveCompInfo() {
    try {
        var comp = activeComp();
        if (!comp) {
            return JSON.stringify({ error: "No active composition" });
        }

        return JSON.stringify({
            name: comp.name,
            fps: comp.frameRate,
            width: comp.width,
            height: comp.height,
            pixelAspect: comp.pixelAspect
        });
    } catch (e) {
        return JSON.stringify({ error: e.toString() });
    }
}

// Add or update time remap keyframe
function addTimeRemapKeyframe(layerIndex, layerName, frame, value, keyframeType, compFps) {
    try {
        app.beginUndoGroup("Add Time Remap Keyframe");

        var comp = activeComp();
        if (!comp) {
            return "Error: No active composition";
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer) {
            return "Error: Layer not found - " + layerName;
        }

        // Enable time remapping if not already enabled
        var justEnabled = false;
        if (!layer.timeRemapEnabled) {
            layer.timeRemapEnabled = true;
            justEnabled = true;
        }

        var timeRemapProp = layer.property("ADBE Time Remapping");

        if (!timeRemapProp) {
            return "Error: Cannot access time remap property";
        }

        // ONLY when first enabling: Keep the first keyframe, remove the second
        // AE creates 2 keyframes when enabling time remap (start and end)
        // We keep the first one to prevent auto-disable
        if (justEnabled && timeRemapProp.numKeys >= 2) {
            for (var k = timeRemapProp.numKeys; k >= 2; k--) {
                timeRemapProp.removeKey(k);
            }

            // Set first keyframe to Hold interpolation
            if (keyframeType === "hold") {
                timeRemapProp.setInterpolationTypeAtKey(1,
                    KeyframeInterpolationType.LINEAR,
                    KeyframeInterpolationType.HOLD);
            }
        }

        // Convert frame to time in comp timeline
        var compTime = frame / compFps;

        // Convert value (source frame number) to time in source timeline.
        // Value is 1-based (user enters 1, 2, 3...), so the source time is
        // (value - 1) / sourceFps using the layer's own frame rate.
        var sourceFps = sourceFrameRate(layer, compFps);
        var sourceTime = (value - 1) / sourceFps;

        // Use setValueAtTime to create or update keyframe
        // This method is more reliable than addKey as it automatically handles duplicates
        timeRemapProp.setValueAtTime(compTime, sourceTime);

        // Find the keyframe we just created/updated and set interpolation
        setKeyframeInterpolation(timeRemapProp, keyIndexAtTime(timeRemapProp, compTime), keyframeType);

        // Mirror the import path (removeFirstKeyframeIfNeeded): enabling Time
        // Remap makes AE auto-create a keyframe at comp frame 1. When the data
        // being added does not start there, that auto key is a phantom that
        // would otherwise survive and show up in the table at row 1. Safe to
        // drop: the data key we just set keeps Time Remap enabled. frame is
        // 0-based, so "starts at frame 1" is frame === 0.
        if (justEnabled && frame !== 0) {
            for (var i = 1; i <= timeRemapProp.numKeys; i++) {
                if (Math.round(timeRemapProp.keyTime(i) * compFps) + 1 === 1) {
                    timeRemapProp.removeKey(i);
                    break;
                }
            }
        }

        app.endUndoGroup();
        return "true";

    } catch (e) {
        app.endUndoGroup();
        return "Error: " + e.toString();
    }
}

/**
 * Delete a time remap keyframe.
 *
 * Frames passed here are 0-based comp frames. When deleting the very last
 * keyframe, AE would auto-disable Time Remap, so a temporary placeholder
 * keyframe is parked at comp time 100.0s first to keep the property enabled.
 */
function deleteTimeRemapKeyframe(layerIndex, layerName, frame) {
    try {
        app.beginUndoGroup("Delete Time Remap Keyframe");

        var comp = activeComp();
        if (!comp) {
            return "Error: No active composition";
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer || !layer.timeRemapEnabled) {
            // No-op: the panel lets users clear cells on layers that never had
            // Time Remap enabled, and a layer lookup can legitimately miss
            // after the selection changes. With no Time Remap there are no
            // keyframes to delete, so report success instead of an error.
            return "true";
        }

        var timeRemapProp = layer.property("ADBE Time Remapping");
        var compFps = comp.frameRate;
        var compTime = frame / compFps;

        // Find keyframe to delete
        var keyIndexToDelete = keyIndexAtTime(timeRemapProp, compTime);

        if (keyIndexToDelete !== -1) {
            // Check if this would be the last keyframe
            if (timeRemapProp.numKeys === 1) {
                // Instead of disabling Time Remap, replace this keyframe with a temporary one
                // at a different location to keep Time Remap enabled
                var sourceFps = sourceFrameRate(layer, compFps);
                var sourceDuration = 1.0;
                var sourceItem = layer.source;
                if (sourceItem && sourceItem instanceof FootageItem) {
                    sourceDuration = sourceItem.duration;
                } else if (sourceItem && sourceItem instanceof CompItem) {
                    sourceDuration = sourceItem.duration;
                }

                var sourceFrameCount = Math.ceil(sourceDuration * sourceFps);

                // Create a temporary keyframe at a high frame to keep Time Remap enabled
                var tempCompTime = 100.0; // 100 seconds into comp
                var tempSourceFrame = sourceFrameCount + 1;
                var tempSourceTime = (tempSourceFrame - 1) / sourceFps;

                timeRemapProp.setValueAtTime(tempCompTime, tempSourceTime);

                // Now safe to delete the original keyframe (there's still the temp one)
                timeRemapProp.removeKey(keyIndexToDelete);
            } else {
                // Safe to delete - there are other keyframes
                timeRemapProp.removeKey(keyIndexToDelete);
            }
        }

        app.endUndoGroup();
        return "true";

    } catch (e) {
        app.endUndoGroup();
        return "Error: " + e.toString();
    }
}

// Read existing time remap keyframes
function readTimeRemapKeyframes(layerIndex, layerName) {
    try {
        var comp = activeComp();
        if (!comp) {
            return JSON.stringify({ error: "No active composition" });
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer || !layer.timeRemapEnabled) {
            return JSON.stringify({ keyframes: [] });
        }

        var timeRemapProp = layer.property("ADBE Time Remapping");
        var keyframes = [];
        var compFps = comp.frameRate;
        var sourceFps = sourceFrameRate(layer, compFps);

        for (var i = 1; i <= timeRemapProp.numKeys; i++) {
            var keyTime = timeRemapProp.keyTime(i);
            var keyValue = timeRemapProp.keyValue(i);

            // Convert times to frames (0-based comp frame + 1-based source frame)
            var compFrame = Math.round(keyTime * compFps);
            var sourceFrame = Math.round(keyValue * sourceFps) + 1;

            keyframes.push({
                frame: compFrame,
                value: sourceFrame,
                time: keyTime
            });
        }

        return JSON.stringify({ keyframes: keyframes });

    } catch (e) {
        return JSON.stringify({ error: e.toString() });
    }
}

// Clear all time remap keyframes for a layer (for import)
function clearAllTimeRemapKeyframes(layerIndex, layerName) {
    try {
        app.beginUndoGroup("Clear Time Remap Keyframes");

        var comp = activeComp();
        if (!comp) {
            return "Error: No active composition";
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer) {
            return "Error: Layer not found - " + layerName;
        }

        // If time remap is enabled, remove all keyframes EXCEPT the first one
        // This prevents time remap from auto-disabling
        if (layer.timeRemapEnabled) {
            var timeRemapProp = layer.property("ADBE Time Remapping");

            if (timeRemapProp && timeRemapProp.numKeys >= 2) {
                // Remove from last to second (keep first)
                for (var k = timeRemapProp.numKeys; k >= 2; k--) {
                    timeRemapProp.removeKey(k);
                }
            }
        }

        app.endUndoGroup();
        return "true";

    } catch (e) {
        app.endUndoGroup();
        return "Error: " + e.toString();
    }
}

// Add keyframe for IMPORT ONLY (1-based frame)
function addTimeRemapKeyframe_Import(layerIndex, layerName, frame, value, keyframeType, compFps) {
    try {
        app.beginUndoGroup("Add Time Remap Keyframe Import");

        var comp = activeComp();
        if (!comp) {
            return "Error: No active composition";
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer) {
            return "Error: Layer not found - " + layerName;
        }

        var justEnabled = false;
        if (!layer.timeRemapEnabled) {
            layer.timeRemapEnabled = true;
            justEnabled = true;
        }

        var timeRemapProp = layer.property("ADBE Time Remapping");
        if (!timeRemapProp) {
            return "Error: Cannot access time remap property";
        }

        if (justEnabled && timeRemapProp.numKeys >= 2) {
            timeRemapProp.removeKey(2);
        }

        // Convert 1-based frame to time
        var compTime = (frame - 1) / compFps;

        var sourceFps = sourceFrameRate(layer, compFps);
        var sourceTime = (value - 1) / sourceFps;
        timeRemapProp.setValueAtTime(compTime, sourceTime);

        setKeyframeInterpolation(timeRemapProp, keyIndexAtTime(timeRemapProp, compTime), keyframeType);

        app.endUndoGroup();
        return "true";

    } catch (e) {
        app.endUndoGroup();
        return "Error: " + e.toString();
    }
}

// Remove first keyframe if CSV doesn't start at frame 1
function removeFirstKeyframeIfNeeded(layerIndex, layerName, firstFrameFromCSV, fps) {
    try {
        app.beginUndoGroup("Remove First Keyframe");

        var comp = activeComp();
        if (!comp) {
            return "Error: No active composition";
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer || !layer.timeRemapEnabled) {
            return "true";
        }

        var timeRemapProp = layer.property("ADBE Time Remapping");

        if (firstFrameFromCSV > 1 && timeRemapProp && timeRemapProp.numKeys > 1) {
            for (var i = 1; i <= timeRemapProp.numKeys; i++) {
                var keyTime = timeRemapProp.keyTime(i);
                var keyFrame = Math.round(keyTime * fps) + 1;

                if (keyFrame === 1) {
                    timeRemapProp.removeKey(i);
                    break;
                }
            }
        }

        app.endUndoGroup();
        return "true";

    } catch (e) {
        app.endUndoGroup();
        return "Error: " + e.toString();
    }
}

// Trim layer duration
function trimLayerDuration(layerIndex, layerName, endFrame, maxFrame, fps) {
    try {
        app.beginUndoGroup("Trim Layer Duration");

        var comp = activeComp();
        if (!comp) {
            return "Error: No active composition";
        }

        var layer = findLayer(comp, layerIndex, layerName);
        if (!layer) {
            return "Error: Layer not found - " + layerName;
        }

        if (!layer.timeRemapEnabled) {
            return "Error: Time remap not enabled for " + layerName;
        }

        var timeRemapProp = layer.property("ADBE Time Remapping");
        var firstKeyframeTime = 999999;

        if (timeRemapProp && timeRemapProp.numKeys > 0) {
            for (var i = 1; i <= timeRemapProp.numKeys; i++) {
                var keyTime = timeRemapProp.keyTime(i);
                if (keyTime < firstKeyframeTime) {
                    firstKeyframeTime = keyTime;
                }
            }
        }

        if (firstKeyframeTime === 999999) {
            firstKeyframeTime = 0;
        }

        var endTime;
        if (endFrame && endFrame > 0) {
            endTime = (endFrame - 1) / fps;
        } else {
            endTime = comp.duration;
        }

        layer.outPoint = endTime;
        layer.inPoint = firstKeyframeTime;

        app.endUndoGroup();
        return "true";

    } catch (e) {
        app.endUndoGroup();
        return "Error: " + e.toString();
    }
}

/**
 * Remove Time Remap from every selected layer (disables Time Remapping, which
 * deletes its keyframes). No dialog — the panel shows its own confirmation.
 * @return {string} "true" on success, "Error: ..." otherwise.
 */
function removeAllTimeRemap() {
    var comp = activeComp();
    if (!comp) return "Error: No active composition";

    var selectedLayers = comp.selectedLayers;
    if (selectedLayers.length === 0) return "Error: No layers selected";

    app.beginUndoGroup("Remove All Time Remap");
    try {
        for (var i = 0; i < selectedLayers.length; i++) {
            if (selectedLayers[i].canSetTimeRemapEnabled) {
                selectedLayers[i].timeRemapEnabled = false;
            }
        }
        app.endUndoGroup();
        return "true";
    } catch (e) {
        app.endUndoGroup();
        return e.toString();
    }
}

/**
 * Displays ScriptUI dialog for confirmation.
 * @return {string} "true" if confirmed, "false" if cancelled.
 */
function ConfirmDialog() {
    var comp = activeComp();
    if (!comp) return "Error: No active composition";

    var selectedLayers = comp.selectedLayers;
    if (selectedLayers.length === 0) return "Error: No layers selected";

    var dlg = new Window("dialog", "Reset Property");
    dlg.orientation = "column";
    dlg.alignChildren = ["fill", "top"];
    dlg.spacing = 15;
    dlg.margins = 20;

    var textGroup = dlg.add("group");
    textGroup.orientation = "column";
    textGroup.alignChildren = ["left", "top"];
    textGroup.spacing = 5;

    var title = textGroup.add("statictext", undefined, "Reset Time Remap?");

    title.graphics.font = ScriptUI.newFont(title.graphics.font.name, "BOLD", 14);

    textGroup.add("statictext", undefined, "This will remove all keyframes and disable");
    textGroup.add("statictext", undefined, "Time Remapping for " + selectedLayers.length + " selected layer(s).");

    var btnGroup = dlg.add("group");
    btnGroup.orientation = "row";
    btnGroup.alignment = ["right", "top"];
    btnGroup.spacing = 10;

    var cancelBtn = btnGroup.add("button", undefined, "Cancel", { name: "cancel" });
    var okBtn = btnGroup.add("button", undefined, "Remove All", { name: "ok" });


    if (dlg.show() == 1) { // If user clicks "Remove All"
        app.beginUndoGroup("Remove All Time Remap");
        try {
            for (var i = 0; i < selectedLayers.length; i++) {
                if (selectedLayers[i].canSetTimeRemapEnabled) {
                    selectedLayers[i].timeRemapEnabled = false;
                }
            }
            app.endUndoGroup();
            return "true";
        } catch (e) {
            app.endUndoGroup();
            return e.toString();
        }
    } else {
        return "false"; // User cancelled
    }
}

/**
 * Build the four camera-link expression strings. sourceRef is the JS
 * expression prefix used to reach the linked comp: createCompFromSelection
 * targets the pre-comp with thisLayer.source, addCameraLinkExpression targets
 * the parent layer's source directly. See the rebuild script on why the source
 * string is interpolated inline rather than concatenated per-expression.
 */
function cameraExpressions(sourceRef) {
    // NOTE: the original expressions embed the two characters backslash-n (not
    // a real newline) between statements. That byte-exact form is preserved.
    var p = 'for (var i = 1; i < ' + sourceRef + '.numLayers + 1; ++i) {\\n' +
        'bclr = ' + sourceRef + '.layer(i);\\n' +
        'if (bclr.name.indexOf("camera") == 0 && (bclr.time>=bclr.inPoint) && (bclr.time<bclr.outPoint)){\\n';
    var scale = 'transform.scale;\\n' + p +
        'bc = ' + sourceRef + '.layer(i);\\n' +
        'scl = bc.scale.valueAtTime(time-thisLayer.startTime) * 0.01;\\n' +
        'while (true){\\n' +
        'if(!bc.hasParent) break;\\n' +
        'bc = bc.parent;\\n' +
        'for (var i=0; i < 2; i++) {scl[i]*=bc.scale.valueAtTime(time-thisLayer.startTime)[i]/100}\\n' +
        '}\\n' +
        '[1/scl[0]*transform.scale[0],1/scl[1]*transform.scale[1]]\\n' +
        'break;}transform.scale;}';
    var pos = 'transform.position;\\n' + p +
        sourceRef + '.layer(i).transform.anchorPoint.valueAtTime(time-thisLayer.startTime);\\n' +
        'break;}transform.position;}';
    var rot = 'transform.rotation;\\n' + p +
        'rt = ' + sourceRef + '.layer(i).toWorldVec([1,0,0],time-thisLayer.startTime); -radiansToDegrees(Math.atan2(rt[1],rt[0]));\\n' +
        'break;}transform.rotation;}';
    var anchor = 'transform.anchorPoint;\\n' + p +
        'bc = ' + sourceRef + '.layer(i);\\n' +
        'bc.toWorld(bc.anchorPoint.valueAtTime(time-thisLayer.startTime));\\n' +
        'break;}transform.anchorPoint;}';
    return { scale: scale, pos: pos, rot: rot, anchor: anchor };
}

function createCameraSolid(w, h, dataJson) {
    var comp = activeComp();
    if (!comp) return "Error: No active comp";
    var data = eval(dataJson);
    if (!data || !data.length) return "Error: No camera data";
    app.beginUndoGroup("Import XDTS Camera");
    var solid = comp.layers.addSolid([1, 1, 1], "camera", w, h, 1.0);
    solid.guideLayer = true;
    solid.label = 1;
    var pos = solid.property("Position");
    var scl = solid.property("Scale");
    var rot = solid.property("Rotation");
    for (var j = 0; j < data.length; j++) {
        var d = data[j];
        var t = (d.f - 1) * comp.frameDuration;
        pos.setValueAtTime(t, [d.x, d.y]);
        scl.setValueAtTime(t, [d.s, d.s, 100]);
        rot.setValueAtTime(t, d.r);
    }
    var maskGrp = solid.property("ADBE Mask Parade");
    var mask = maskGrp.addProperty("ADBE Mask Atom");
    mask.name = "Mask 1";
    var shape = new Shape();
    shape.vertices = [[0, 0], [w, 0], [w, h], [0, h]];
    shape.closed = true;
    mask.property("ADBE Mask Shape").setValue(shape);
    mask.inverted = true;
    var fx = solid.property("ADBE Effect Parade");
    var stroke = fx.addProperty("Stroke");
    stroke.property("ADBE Stroke-0001").setValue(1);
    stroke.property("ADBE Stroke-0010").setValue(1);
    stroke.property("ADBE Stroke-0002").setValue([0, 80/255, 1]);
    stroke.property("ADBE Stroke-0003").setValue(5.0);
    stroke.property("ADBE Stroke-0004").setValue(100);
    stroke.property("ADBE Stroke-0005").setValue(100);
    stroke.property("ADBE Stroke-0008").setValue(0);
    stroke.property("ADBE Stroke-0009").setValue(100);
    stroke.property("ADBE Stroke-0006").setValue(0);
    stroke.property("ADBE Stroke-0007").setValue(3);
    app.endUndoGroup();
    return "true";
}

function createCompFromSelection(w, h) {
    var sel = app.project.selection;
    if (!sel || sel.length === 0) return "Error: No item selected";
    var comp = sel[0];
    if (!(comp instanceof CompItem)) return "Error: Selected item is not a comp";
    app.beginUndoGroup("New Comp from Selection");
    var newComp = app.project.items.addComp("Camera", w, h, 1, comp.duration, comp.frameRate);
    var preCompLayer = newComp.layers.add(comp);
    var exprs = cameraExpressions("thisLayer.source");
    var t = preCompLayer.property("ADBE Transform Group");
    if (t) {
        try { t.property("ADBE Scale").expression = exprs.scale; } catch (e) {}
        try { t.property("ADBE Position").expression = exprs.pos; } catch (e) {}
        try { t.property("ADBE Rotate Z").expression = exprs.rot; } catch (e) {}
        try { t.property("ADBE Anchor Point").expression = exprs.anchor; } catch (e) {}
    }
    app.endUndoGroup();
    return "true";
}

function addCameraLinkExpression(w, h) {
    var comp = activeComp();
    if (!comp) return "Error: No active comp";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: No layer selected";
    app.beginUndoGroup("Add Camera Link Expression");
    var exprs = cameraExpressions("source");
    for (var s = 0; s < sel.length; s++) {
        var layer = sel[s];
        var t = layer.property("ADBE Transform Group");
        if (t) {
            try {
                var scaleProp = t.property("ADBE Scale");
                if (scaleProp && scaleProp.canSetExpression) scaleProp.expression = exprs.scale;
                var posProp = t.property("ADBE Position");
                if (posProp && posProp.canSetExpression) posProp.expression = exprs.pos;
                var rotProp = t.property("ADBE Rotate Z");
                if (rotProp && rotProp.canSetExpression) rotProp.expression = exprs.rot;
                var anchorProp = t.property("ADBE Anchor Point");
                if (anchorProp && anchorProp.canSetExpression) anchorProp.expression = exprs.anchor;
            } catch (e) {}
        }
    }
    app.endUndoGroup();
    return "true";
}

/**
 * Self-updater helpers (panel updater.js drives these via evalHost).
 * The host script lives at <installRoot>/host/hostscript.jsx, so the install
 * root is always Folder($.fileName).parent.parent — no path has to come from
 * the panel.
 */

/**
 * Decode a base64 string to a binary string of single-char bytes, using a
 * hand-rolled ES3-safe decoder (ExtendScript has no atob).
 */
function base64Decode(base64) {
    var lookup = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var result = "";
    var buffer = [0, 0, 0];
    var byteCount = 0;
    var i = 0;
    for (i = 0; i < base64.length; i++) {
        var c = base64.charAt(i);
        if (c === "=" || c === "" ) break; // padding terminates the stream
        var index = lookup.indexOf(c);
        if (index < 0) continue; // skip whitespace/newlines
        buffer[byteCount] = index;
        byteCount++;
        if (byteCount === 4) {
            result += String.fromCharCode(
                (buffer[0] << 2) | (buffer[1] >> 4),
                ((buffer[1] & 15) << 4) | (buffer[2] >> 2),
                ((buffer[2] & 3) << 6) | buffer[3]
            );
            byteCount = 0;
        }
    }
    if (byteCount === 2) {
        result += String.fromCharCode((buffer[0] << 2) | (buffer[1] >> 4));
    } else if (byteCount === 3) {
        result += String.fromCharCode(
            (buffer[0] << 2) | (buffer[1] >> 4),
            ((buffer[1] & 15) << 4) | (buffer[2] >> 2)
        );
    }
    return result;
}

/**
 * The panel resolves its own install root once via CEP getSystemPath and
 * passes it to every updater function. The host can never derive it itself:
 * every call runs as a string through evalScript (HOST_FUNCS + ';' + script),
 * where $.fileName is empty and File($.fileName) is a broken path.
 */
function trimRoot(installRoot) {
    var s = String(installRoot);
    if (s.charAt(s.length - 1) === "/") s = s.substring(0, s.length - 1);
    return s;
}

/**
 * Read the installed copy's version.json (the local version the updater
 * compares against). Returns its raw text, or "null" when it is absent.
 */
function readUpdaterVersion(installRoot) {
    installRoot = trimRoot(installRoot);
    try {
        var localFile = new File(installRoot + "/version.json");
        if (!localFile.exists) return "null";
        localFile.encoding = "UTF-8";
        localFile.open("r");
        var content = localFile.read();
        localFile.close();
        return content;
    } catch (e) {
        return "Error: " + e.toString();
    }
}

/**
 * Recursively create a folder chain (Folder.create() only makes one level).
 * ES3-safe; returns true when the folder exists by the end.
 */
function ensureFolder(folder) {
    try {
        if (folder.exists) return true;
        var parent = folder.parent;
        if (parent === null) return false; // can't create above the drive root
        if (!ensureFolder(parent)) return false;
        return folder.create();
    } catch (e) {
        return false;
    }
}

/**
 * Root of the staging dir where update payloads are written before being
 * swapped into place.
 */
function stageRoot(installRoot) {
    return trimRoot(installRoot) + "/.timesheet-update/staging/";
}

/**
 * Write an update payload (base64) to the staging dir. The running panel's own
 * HTML/JS files are memory-mapped by CEF and cannot be overwritten in place
 * (ExtendScript File.open fails, even "e"), so files are always staged first
 * and swapped in place by applyStagedUpdate (with a Startup-script fallback).
 * filePath must be extension-relative; ".." traversal is rejected. Encoding
 * BINARY + a pre-decoded byte string preserves bytes exactly (no CRLF
 * translation).
 */
function writeUpdaterFile(installRoot, filePath, base64) {
    try {
        if (!filePath || filePath.indexOf("..") !== -1 || filePath.indexOf("/") === 0) {
            return "Error: Invalid update path - " + filePath;
        }
        var target = new File(stageRoot(installRoot) + filePath);
        if (!ensureFolder(target.parent)) {
            return "Error: Cannot create folder - " + filePath;
        }
        var data = base64Decode(base64);
        target.encoding = "BINARY";
        if (!target.open("w")) {
            return "Error: Cannot open for write - " + filePath +
                " (error: " + target.error + ")";
        }
        target.write(data);
        target.close();
        return "staged";
    } catch (e) {
        return "Error: " + e.toString();
    }
}

/**
 * Manifest of staged files (one extension-relative path per line). Written by
 * finishStagedUpdate; consumed by the standalone Startup swap script.
 */
function updateManifestFile(installRoot) {
    return trimRoot(installRoot) + "/.timesheet-update/manifest.txt";
}

/**
 * List staged files under <stageRoot> by walking the folder tree. Returns an
 * array of extension-relative paths (forward slashes).
 */
function listStagedFiles(installRoot) {
    var result = [];
    var root = new Folder(stageRoot(installRoot));
    var walk = function (folder, prefix) {
        var entries = folder.getFiles();
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            var rel = prefix + e.name;
            if (e instanceof Folder) {
                walk(e, rel + "/");
            } else {
                result[result.length] = rel;
            }
        }
    };
    if (root.exists) walk(root, "");
    return result;
}

/**
 * Write the manifest file for the current staged set. Returns "true"/Error.
 */
function writeUpdateManifest(installRoot) {
    try {
        var files = listStagedFiles(installRoot);
        var mf = new File(updateManifestFile(installRoot));
        if (!ensureFolder(mf.parent)) {
            return "Error: Cannot create manifest folder";
        }
        mf.encoding = "UTF-8";
        if (!mf.open("w")) {
            return "Error: Cannot open manifest - " + mf.error;
        }
        for (var i = 0; i < files.length; i++) {
            mf.writeln(files[i]);
        }
        mf.close();
        return "true";
    } catch (e) {
        return "Error: " + e.toString();
    }
}

/**
 * Emit the standalone Startup swap script into AE's Scripts/Startup folder.
 * It is the FALLBACK for applyStagedUpdate: it runs at AE launch, BEFORE any
 * CEP panel loads, so no panel file is memory-mapped and every delete+rename
 * succeeds. It is only used when the in-process swap could not move some
 * files; after a full success cleanupStagedUpdate deletes it. The script is
 * fully self-contained (no host deps): it reads the staged manifest, then for
 * each file deletes the installed copy and renames the staged file into place.
 *
 * installRoot must be inlined because the script runs standalone.
 */
function emitStartupSwap(installRoot, startupFolder) {
    var script = [
        "// Timesheet self-updater: swap staged update into place at AE launch.",
        "// Generated by the panel; safe to delete. Runs before CEP loads.",
        "var __installRoot = " + JSON.stringify(installRoot) + ";",
        "var __manifest = __installRoot + '/.timesheet-update/manifest.txt';",
        "var __staging = __installRoot + '/.timesheet-update/staging/';",
        "function __mkdirs(folder) {",
        "  if (folder.exists) return true;",
        "  var parent = folder.parent;",
        "  if (parent === null) return false;",
        "  if (!__mkdirs(parent)) return false;",
        "  return folder.create();",
        "}",
        "function __readLines(file) {",
        "  file.open('r');",
        "  var lines = [];",
        "  while (!file.eof) lines[lines.length] = file.readln();",
        "  file.close();",
        "  return lines;",
        "}",
        "function __removeTree(folder) {",
        "  if (!folder.exists) return;",
        "  var entries = folder.getFiles();",
        "  for (var j = 0; j < entries.length; j++) {",
        "    var x = entries[j];",
        "    if (x instanceof Folder) __removeTree(x);",
        "    else x.remove();",
        "  }",
        "  folder.remove();",
        "}",
        "try {",
        "  var mf = new File(__manifest);",
        "  if (!mf.exists) { /* nothing staged */ }",
        "  else {",
        "    var paths = __readLines(mf);",
        "    for (var i = 0; i < paths.length; i++) {",
        "      var rel = paths[i];",
        "      if (!rel) continue;",
        "      var staged = new File(__staging + rel);",
        "      if (!staged.exists) continue;",
        "      var target = new File(__installRoot + '/' + rel);",
        "      if (!__mkdirs(target.parent)) continue;",
        "      if (target.exists) target.remove();",
        "      staged.rename(target.fullName);",
        "    }",
        "    mf.remove();",
        "  }",
        "  __removeTree(new Folder(__installRoot + '/.timesheet-update'));",
        "} catch (__e) { } // never fail AE startup for an update"
    ].join(String.fromCharCode(10));

    var out = new File(startupFolder + "/TimesheetRestartUpdate.jsx");
    out.encoding = "UTF-8";
    if (!out.open("w")) {
        return "Error: Cannot write startup script - " + out.error;
    }
    out.write(script);
    out.close();
    return "true";
}

/**
 * Stage the version.json text (so the swap moves the new version.json too),
 * write the manifest, and emit the Startup swap script. Called by the panel
 * after all files are staged. Returns "true" or an Error string.
 */
function finishStagedUpdate(installRoot) {
    installRoot = trimRoot(installRoot);
    try {
        // The panel stages version.json itself; the manifest then captures it.
        var manifestRes = writeUpdateManifest(installRoot);
        if (manifestRes !== "true") return manifestRes;
        // AE startup folder uses the app version as the subfolder name.
        // Folder.appData is a Folder OBJECT in ExtendScript (not a string);
        // .fsName is required before concatenating a path.
        var startup = Folder.appData.fsName + "/Adobe/After Effects/" + app.version + "/Scripts/Startup";
        if (!ensureFolder(new Folder(startup))) {
            return "Error: Cannot create startup folder - " + startup;
        }
        return emitStartupSwap(installRoot, startup);
    } catch (e) {
        return "Error: " + e.toString();
    }
}

/**
 * Delete a folder tree recursively (Folder.remove() only works when empty).
 * ES3-safe; never throws.
 */
function removeTree(folder) {
    try {
        if (!folder.exists) return;
        var entries = folder.getFiles();
        for (var i = 0; i < entries.length; i++) {
            var e = entries[i];
            if (e instanceof Folder) {
                removeTree(e);
            } else {
                e.remove();
            }
        }
        folder.remove();
    } catch (e) { }
}

/**
 * Swap the staged update into the install folder, in-process, right after the
 * panel finishes downloading. delete + rename (never open("w")) because a
 * running panel's files are memory-mapped by CEF; on Windows delete access is
 * shared so the swap usually beats the lock. The Startup swap script emitted
 * by finishStagedUpdate is left in place as a fallback for any file that stays
 * locked, so the update completes at the next AE launch either way.
 *
 * Returns "applied" when every staged file moved, "partial:<n>" when some
 * failed (n = number that failed), or an Error string.
 */
function applyStagedUpdate(installRoot) {
    installRoot = trimRoot(installRoot);
    try {
        var finish = finishStagedUpdate(installRoot);
        if (typeof finish === "string" && finish.indexOf("Error:") === 0) {
            return finish; // fallback script not written; do not swap blind
        }
        var staged = listStagedFiles(installRoot);
        var missed = 0;
        for (var i = 0; i < staged.length; i++) {
            var rel = staged[i];
            var src = new File(stageRoot(installRoot) + rel);
            var dst = new File(installRoot + "/" + rel);
            if (!ensureFolder(dst.parent)) { missed++; continue; }
            if (dst.exists) {
                if (!dst.remove()) { missed++; continue; }
            }
            if (!src.rename(dst.fullName)) { missed++; continue; }
        }
        if (missed === 0) return "applied";
        return "partial:" + missed;
    } catch (e) {
        return "Error: " + e.toString();
    }
}

/**
 * Remove all artifacts of a completed update: manifest, staging tree,
 * .timesheet-update/, and the emitted Startup swap script. Call only after
 * applyStagedUpdate reported "applied" (or once enough for a redownload).
 * Returns "true".
 */
function cleanupStagedUpdate(installRoot) {
    installRoot = trimRoot(installRoot);
    try {
        var mf = new File(updateManifestFile(installRoot));
        if (mf.exists) mf.remove();
        removeTree(new Folder(stageRoot(installRoot)));
        removeTree(new Folder(installRoot + "/.timesheet-update"));
        var startup = Folder.appData.fsName + "/Adobe/After Effects/" + app.version + "/Scripts/Startup";
        var sto = new File(startup + "/TimesheetRestartUpdate.jsx");
        if (sto.exists) sto.remove();
        return "true";
    } catch (e) {
        return "Error: " + e.toString();
    }
}

/* -------------------------------------------------------------------------
 * File List (folder scan used by the panel's "List" modal)
 *
 * The panel cannot enumerate a folder through the <input type=file> path used
 * by Preview/Import (it only yields the picked file, never a folder path), so
 * scanning + reading live here. Results are JSON *strings* (the panel parses
 * them), matching the other structured host functions.
 * ---------------------------------------------------------------------- */

/**
 * True for the two timing-sheet formats the panel can import (case-insensitive).
 */
function isTimingSheetFile(name) {
    var lower = String(name).toLowerCase();
    if (lower.length > 5 && lower.substring(lower.length - 5) === ".xdts") return true;
    if (lower.length > 4 && lower.substring(lower.length - 4) === ".csv") return true;
    return false;
}

/**
 * Recursively scan rootPath for .xdts / .csv files.
 *
 * Returns JSON:
 *   { folder, files: [{ name, path, rel, size, modified }], truncated }
 * or { error } when the folder cannot be resolved.
 *
 * Caps: depth 8 and 500 files so a huge tree cannot hang AE's UI thread.
 * Dot-folders are skipped (version-control/OS noise).
 */
function scanSheetFolder(rootPath) {
    var maxDepth = 8;
    var maxFiles = 500;
    var files = [];
    var truncated = false;

    function walk(folder, relPrefix, depth) {
        var entries = folder.getFiles();
        if (!entries) return;
        for (var i = 0; i < entries.length; i++) {
            var entry = entries[i];
            if (entry instanceof Folder) {
                if (depth >= maxDepth) continue;
                var childName = String(entry.name);
                if (childName.charAt(0) === ".") continue;
                walk(entry, relPrefix + childName + "/", depth + 1);
                if (truncated) return;
            } else if (entry instanceof File) {
                if (!isTimingSheetFile(entry.name)) continue;
                files.push({
                    name: String(entry.name),
                    path: String(entry.fsName),
                    rel: relPrefix + String(entry.name),
                    size: entry.length,
                    modified: entry.modified ? entry.modified.getTime() : 0
                });
                if (files.length >= maxFiles) {
                    truncated = true;
                    return;
                }
            }
        }
    }

    try {
        var root = new Folder(String(rootPath));
        if (!rootPath || !root.exists) {
            return JSON.stringify({ error: "Folder not found" });
        }

        walk(root, "", 0);

        // Newest first, then path, so freshly exported sheets sit on top.
        files.sort(function (a, b) {
            if (b.modified !== a.modified) return b.modified - a.modified;
            if (a.rel < b.rel) return -1;
            if (a.rel > b.rel) return 1;
            return 0;
        });

        return JSON.stringify({
            folder: String(root.fsName),
            files: files,
            truncated: truncated
        });
    } catch (e) {
        return JSON.stringify({ error: e.toString() });
    }
}

/**
 * Read one timing-sheet file as UTF-8 text for Preview/Import.
 * Returns JSON { ok: true, content } or { ok: false, error } — a JSON envelope
 * (rather than the raw text) so a file whose content happens to start with
 * "Error:" can never be mistaken for a failed read.
 */
function readSheetFileText(filePath) {
    try {
        var f = new File(String(filePath));
        if (!f.exists) {
            return JSON.stringify({ ok: false, error: "File not found - " + String(filePath) });
        }
        f.encoding = "UTF-8";
        if (!f.open("r")) {
            return JSON.stringify({ ok: false, error: "Cannot open file - " + String(filePath) });
        }
        var content = f.read();
        f.close();
        return JSON.stringify({ ok: true, content: content });
    } catch (e) {
        return JSON.stringify({ ok: false, error: e.toString() });
    }
}
`;

// HOST_BUNDLE_SHA256=b59f236478b27f3d08335341d7ae5ef7b19a9a62ec4448933005e83333573d65
