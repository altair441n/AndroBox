(function (global) {
  const DEFAULT_REMOTE_DIR = '/sdcard';

  function normalizeRemotePath(input) {
    const parts = [];
    String(input || '/').replace(/\\/g, '/').trim().split('/').forEach(part => {
      if (!part || part === '.') return;
      if (part === '..') {
        parts.pop();
        return;
      }
      parts.push(part);
    });
    return `/${parts.join('/')}`;
  }

  function parentRemotePath(remotePath) {
    const normalized = normalizeRemotePath(remotePath);
    if (normalized === '/') return '/';
    return normalized.slice(0, normalized.lastIndexOf('/')) || '/';
  }

  function joinRemotePath(dir, name) {
    const entry = String(name || '');
    if (!entry || entry === '.' || entry === '..' || /[/\\\0]/.test(entry)) {
      throw new Error('非法文件名');
    }
    const base = normalizeRemotePath(dir);
    return base === '/' ? `/${entry}` : `${base}/${entry}`;
  }

  function formatEntrySize(bytes) {
    if (bytes == null || !Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 'B';
    units.some(next => {
      if (value < 1024) return true;
      value /= 1024;
      unit = next;
      return false;
    });
    const rounded = value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1);
    return `${rounded} ${unit}`;
  }

  function skipLocalName(name) {
    return name === '.DS_Store' || name === 'Thumbs.db';
  }

  function uploadCopyName(name, taken) {
    const dot = String(name).lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    const first = `${stem} 副本${ext}`;
    if (!taken.has(first)) return first;
    let index = 2;
    let candidate = `${stem} 副本 ${index}${ext}`;
    while (taken.has(candidate)) {
      index += 1;
      candidate = `${stem} 副本 ${index}${ext}`;
    }
    return candidate;
  }

  function planUploadNames(items, existingNames, mode) {
    const taken = new Set(existingNames || []);
    const plan = [];
    items.forEach(item => {
      if (!item || !item.name || skipLocalName(item.name)) return;
      let remoteName = item.name;
      if (taken.has(remoteName)) {
        remoteName = mode === 'copy' ? uploadCopyName(item.name, taken) : item.name;
      }
      if (mode === 'copy') taken.add(remoteName);
      plan.push({localPath: item.localPath, remoteName});
    });
    return plan;
  }

  function uploadConflictMessage(conflicts) {
    const folders = conflicts.filter(item => item.directory);
    const replacingFiles = conflicts.length - folders.length;
    if (conflicts.length === 1) {
      const item = conflicts[0];
      if (item.directory) {
        return `「${item.name}」已存在。将覆盖其中的同名文件，手机上多出的文件会保留。副本将保存为「${item.copyName}」。`;
      }
      return `「${item.name}」已存在。将覆盖原内容，副本将保存为「${item.copyName}」。`;
    }
    const preview = conflicts.slice(0, 3).map(item => `「${item.name}」保存为「${item.copyName}」`).join('，');
    const rest = conflicts.length > 3 ? `，等 ${conflicts.length} 项` : '';
    if (folders.length && !replacingFiles) {
      return `有同名文件夹，将覆盖其中的同名文件，手机上多出的文件会保留。副本将${preview}${rest}。`;
    }
    if (folders.length && replacingFiles) {
      return `有同名项目。文件会覆盖原内容，文件夹会覆盖其中的同名文件，手机上多出的文件会保留。副本将${preview}${rest}。`;
    }
    return `有同名项目，将覆盖原内容。副本将${preview}${rest}。`;
  }

  function uploadConflictAction() {
    return '覆盖';
  }

  function pruneNestedEntries(entries) {
    const list = Array.isArray(entries) ? entries.filter(Boolean) : [];
    const pathOf = item => normalizeRemotePath(typeof item === 'string' ? item : item.remotePath);
    const selectedPaths = new Set(list.map(pathOf));
    const seen = new Set();
    return list.filter(item => {
      const current = pathOf(item);
      if (seen.has(current)) return false;
      let cursor = parentRemotePath(current);
      while (cursor && cursor !== '/') {
        if (selectedPaths.has(cursor)) return false;
        cursor = parentRemotePath(cursor);
      }
      seen.add(current);
      return true;
    });
  }

  function planDownloadNames(entries, existingNames, mode) {
    const taken = new Set(existingNames || []);
    const batchUsed = new Set();
    const plan = [];
    (Array.isArray(entries) ? entries : []).forEach(item => {
      if (!item) return;
      const entry = item.entry || item;
      const name = String(entry && entry.name || '');
      if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
        throw new Error('非法文件名');
      }
      let localName = name;
      if (batchUsed.has(localName)) {
        localName = uploadCopyName(name, taken);
      } else if (taken.has(localName) && mode === 'copy') {
        localName = uploadCopyName(name, taken);
      }
      taken.add(localName);
      batchUsed.add(localName);
      plan.push({
        remotePath: item.remotePath,
        name,
        kind: entry.kind,
        localName
      });
    });
    return plan;
  }

  function downloadConflictMessage(conflicts) {
    const list = Array.isArray(conflicts) ? conflicts : (conflicts ? [conflicts] : []);
    if (list.length === 1) {
      const item = list[0];
      if (item.directory) {
        return `「${item.name}」已存在。将覆盖其中的同名文件，电脑上多出的文件会保留。副本将保存为「${item.copyName}」。`;
      }
      return `「${item.name}」已存在。将覆盖原内容，副本将保存为「${item.copyName}」。`;
    }
    const folders = list.filter(item => item.directory);
    const replacingFiles = list.length - folders.length;
    const preview = list.slice(0, 3).map(item => `「${item.name}」保存为「${item.copyName}」`).join('，');
    const rest = list.length > 3 ? `，等 ${list.length} 项` : '';
    if (folders.length && !replacingFiles) {
      return `有同名文件夹，将覆盖其中的同名文件，电脑上多出的文件会保留。副本将${preview}${rest}。`;
    }
    if (folders.length && replacingFiles) {
      return `有同名项目。文件会覆盖原内容，文件夹会覆盖其中的同名文件，电脑上多出的文件会保留。副本将${preview}${rest}。`;
    }
    return `有同名项目，将覆盖原内容。副本将${preview}${rest}。`;
  }

  function refreshTargetPaths(selected, expandedPaths) {
    const expanded = expandedPaths || [];
    const items = Array.isArray(selected) ? selected.filter(Boolean) : (selected ? [selected] : []);
    if (!items.length) return [DEFAULT_REMOTE_DIR, ...expanded];
    const paths = [];
    items.forEach(item => {
      const target = item.entry.kind === 'dir' || item.entry.kind === 'link'
        ? item.remotePath
        : item.parent;
      paths.push(target);
      expanded.forEach(exp => {
        if (exp === target || String(exp).startsWith(`${target}/`)) paths.push(exp);
      });
    });
    return [...new Set(paths.map(item => normalizeRemotePath(item)))];
  }

  function deviceLabels(devices) {
    const baseOf = device => device.deviceName || device.model || device.id;
    const baseCounts = new Map();
    devices.forEach(device => {
      const base = baseOf(device);
      baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
    });
    const labeled = devices.map(device => {
      const base = baseOf(device);
      const label = baseCounts.get(base) > 1 ? `${base} · ${device.connectionKind || '设备'}` : base;
      return Object.assign({}, device, {label});
    });
    const labelCounts = new Map();
    labeled.forEach(device => {
      labelCounts.set(device.label, (labelCounts.get(device.label) || 0) + 1);
    });
    return labeled.map(device => {
      if ((labelCounts.get(device.label) || 0) < 2) return device;
      return Object.assign({}, device, {label: `${device.label} · ${device.id}`});
    });
  }

  function fileKindIcon(kind) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const type = kind === 'dir' ? 'dir' : kind === 'link' ? 'link' : 'file';
    svg.setAttribute('class', `file-kind-icon is-${type}`);
    const pathNode = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathNode.setAttribute('fill', 'currentColor');
    if (type === 'dir') {
      pathNode.setAttribute('d', 'M4 5V19H20V7H11.5858L9.58579 5H4ZM3 3H10.4142L12.4142 5H21C21.5523 5 22 5.44772 22 6V20C22 20.5523 21.5523 21 21 21H3C2.44772 21 2 20.5523 2 20V4C2 3.44772 2.44772 3 3 3Z');
    } else if (type === 'link') {
      pathNode.setAttribute('d', 'M18.3638 15.5355L16.9496 14.1213L18.3638 12.7071C20.3164 10.7545 20.3164 7.58866 18.3638 5.63604C16.4112 3.68341 13.2453 3.68341 11.2927 5.63604L9.87849 7.05025L8.46428 5.63604L9.87849 4.22182C12.6122 1.48769 17.0437 1.48769 19.7778 4.22182C22.512 6.95596 22.512 11.3874 19.7778 14.1213L18.3638 15.5355ZM15.5353 18.364L14.1211 19.7782C11.387 22.5123 6.95556 22.5123 4.22142 19.7782C1.48729 17.0441 1.48729 12.6126 4.22142 9.87849L5.63563 8.46428L7.04984 9.87849L5.63563 11.2927C3.68301 13.2453 3.68301 16.4112 5.63563 18.3638C7.58826 20.3164 10.7541 20.3164 12.7067 18.3638L14.121 16.9496L15.5352 18.3638L15.5353 18.364ZM14.8282 7.75736L16.2425 9.17157L9.17139 16.2426L7.75717 14.8284L14.8282 7.75736Z');
    } else {
      pathNode.setAttribute('d', 'M15 4H5V20H19V8H15V4ZM3 2.9918C3 2.44405 3.44749 2 3.9985 2H16L20.9997 7L21 20.9925C21 21.5489 20.5551 22 20.0066 22H3.9934C3.44476 22 3 21.5447 3 21.0082V2.9918Z');
    }
    svg.appendChild(pathNode);
    return svg;
  }

  function fileTwistButton(open, remotePath) {
    const twist = document.createElement('button');
    twist.type = 'button';
    twist.className = `file-twist${open ? ' is-open' : ''}`;
    twist.dataset.path = remotePath;
    twist.setAttribute('aria-label', open ? '折叠' : '展开');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const pathNode = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathNode.setAttribute('d', 'M8.5 6.5L15.5 12L8.5 17.5');
    svg.appendChild(pathNode);
    twist.appendChild(svg);
    return twist;
  }

  function fileEntryName(name) {
    const span = document.createElement('span');
    span.className = 'file-entry-name';
    span.textContent = name;
    span.setAttribute('data-tip', name);
    span.setAttribute('data-tip-select', '');
    return span;
  }

  let syncHandler = () => {};

  function mountFileManager(services) {
    if (typeof document === 'undefined') return;
    const ui = global.AndroBoxUI;
    const tip = global.AndroBoxTip;
    if (tip && typeof tip.bindAppTips === 'function') tip.bindAppTips();
    if (mountFileManager.done) return;
    if (!document.getElementById('files')) return;
    mountFileManager.done = true;

    const {showLoading, showToast, runBusy, openModal, registerEscapeHandler, blurSubInput, focusOverlaySurface} = ui;
    const refreshTip = () => {
      if (tip && typeof tip.refreshTip === 'function') tip.refreshTip();
    };

    const fileBrowser = {
      deviceId: null,
      expanded: Object.create(null),
      selection: Object.create(null),
      selectionAnchor: Object.create(null),
      loadingPath: null,
      error: null,
      requestId: 0,
      renderKey: '',
      showHidden: false,
      hiddenMap: Object.create(null)
    };

    services.loadConfig().then(config => {
      if (config && config.fileHidden && typeof config.fileHidden === 'object') {
        Object.assign(fileBrowser.hiddenMap, config.fileHidden);
        if (fileBrowser.deviceId) {
          const next = Boolean(fileBrowser.hiddenMap[fileBrowser.deviceId]);
          if (next !== fileBrowser.showHidden) {
            fileBrowser.showHidden = next;
            renderTree();
          }
        }
      }
    }).catch(() => {});

    function isFilesTabActive() {
      const tab = document.getElementById('files');
      return Boolean(tab && tab.classList.contains('active'));
    }

    function expandedSet() {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) return new Set();
      if (!fileBrowser.expanded[deviceId]) fileBrowser.expanded[deviceId] = new Set();
      return fileBrowser.expanded[deviceId];
    }

    function selectionSet(deviceId = fileBrowser.deviceId) {
      if (!deviceId) return new Set();
      if (!(fileBrowser.selection[deviceId] instanceof Set)) {
        fileBrowser.selection[deviceId] = new Set();
      }
      return fileBrowser.selection[deviceId];
    }

    function resolveCachedEntry(deviceId, remotePath) {
      if (!deviceId || !remotePath) return null;
      const parent = parentRemotePath(remotePath);
      const cached = services.getCachedFileList(deviceId, parent);
      if (!cached) return null;
      const name = remotePath.slice(parent === '/' ? 1 : parent.length + 1);
      const entry = cached.entries.find(item => item.name === name);
      if (!entry || (!fileBrowser.showHidden && entry.name.startsWith('.'))) return null;
      return {entry, parent, remotePath};
    }

    function selectedEntries() {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) return [];
      const resolved = [];
      selectionSet(deviceId).forEach(remotePath => {
        const item = resolveCachedEntry(deviceId, remotePath);
        if (item) resolved.push(item);
      });
      return resolved;
    }

    function activeSelectedEntry() {
      const deviceId = fileBrowser.deviceId;
      const items = selectedEntries();
      if (!items.length) return null;
      const anchor = fileBrowser.selectionAnchor[deviceId];
      if (anchor) {
        const matched = items.find(item => item.remotePath === anchor);
        if (matched) return matched;
      }
      return items[items.length - 1];
    }

    function getVisibleRowPaths() {
      const rows = document.getElementById('file-list');
      if (!rows) return [];
      return [...rows.querySelectorAll('.file-row[data-path]')].map(row => row.dataset.path);
    }

    function uploadDirectory() {
      const selected = selectedEntries();
      if (!selected.length) return DEFAULT_REMOTE_DIR;
      if (selected.length === 1) {
        const item = selected[0];
        if (item.entry.kind === 'dir' || item.entry.kind === 'link') return item.remotePath;
        return item.parent;
      }
      const firstParent = selected[0].parent;
      if (selected.every(item => item.parent === firstParent)) return firstParent;
      return DEFAULT_REMOTE_DIR;
    }

    function setFilePanels(hasDevices) {
      const tabs = document.getElementById('file-device-tabs');
      const browser = document.getElementById('file-browser');
      const empty = document.getElementById('file-empty');
      if (tabs) tabs.classList.toggle('is-hidden', !hasDevices);
      if (browser) browser.classList.toggle('is-hidden', !hasDevices);
      if (empty) empty.classList.toggle('is-hidden', hasDevices);
    }

    function syncFileActionState() {
      const selected = selectedEntries();
      const countNum = selected.length;
      const hasSelected = countNum > 0;
      const isMulti = countNum > 1;
      const hasDevice = Boolean(fileBrowser.deviceId);
      const mkdir = document.getElementById('file-mkdir');
      const pull = document.getElementById('file-pull');
      const push = document.getElementById('file-push');
      const remove = document.getElementById('file-delete');
      const locate = document.getElementById('file-locate');
      if (mkdir) mkdir.disabled = !hasDevice || isMulti;
      if (pull) pull.disabled = !hasSelected;
      if (push) push.disabled = !hasDevice || isMulti;
      if (remove) remove.disabled = !hasSelected;
      if (locate) locate.disabled = countNum !== 1;

      const bar = document.getElementById('file-selection-bar');
      const count = document.getElementById('file-selection-count');
      if (bar) bar.hidden = !(hasDevice && isMulti);
      if (count) count.textContent = `已选 ${countNum} 项`;
    }

    function forgetExpandedUnder(remotePath) {
      const set = expandedSet();
      [...set].forEach(item => {
        if (item === remotePath || item.startsWith(`${remotePath}/`)) set.delete(item);
      });
    }

    function closeFileMkdirModal() {
      const modal = document.getElementById('file-mkdir-modal');
      if (modal) modal.hidden = true;
      const input = document.getElementById('file-mkdir-name');
      if (input) input.value = '';
    }

    function closeFileDeleteModal() {
      const modal = document.getElementById('file-delete-modal');
      if (modal) modal.hidden = true;
      fileBrowser.pendingDelete = null;
    }

    function openFileMkdirModal(kind) {
      if (!fileBrowser.deviceId) return;
      const creatingFile = kind === 'file';
      fileBrowser.createKind = creatingFile ? 'file' : 'dir';
      const modal = document.getElementById('file-mkdir-modal');
      const input = document.getElementById('file-mkdir-name');
      const confirm = document.getElementById('file-mkdir-confirm');
      const message = document.getElementById('file-mkdir-message');
      const title = document.getElementById('file-mkdir-title');
      if (!modal || !input || !confirm) return;
      if (title) title.textContent = creatingFile ? '新建文件' : '新建文件夹';
      input.placeholder = creatingFile ? '文件名称' : '文件夹名称';
      if (message) message.textContent = `将创建在 ${uploadDirectory()}`;
      input.value = '';
      confirm.disabled = true;
      openModal(modal);
      requestAnimationFrame(() => input.focus());
    }

    function openFileDeleteModal() {
      const selected = pruneNestedEntries(selectedEntries());
      const modal = document.getElementById('file-delete-modal');
      const message = document.getElementById('file-delete-message');
      if (!fileBrowser.deviceId || !selected.length || !modal || !message) {
        showToast('请先选择要删除的文件');
        return;
      }
      fileBrowser.pendingDelete = selected;
      if (selected.length === 1) {
        const target = selected[0];
        message.textContent = target.entry.kind === 'dir'
          ? `确定删除文件夹「${target.entry.name}」吗？里面的内容会一起删除，且无法恢复。`
          : `确定删除「${target.entry.name}」吗？删除后无法恢复。`;
      } else {
        const hasDir = selected.some(item => item.entry.kind === 'dir');
        message.textContent = hasDir
          ? `确定删除选中的 ${selected.length} 项吗？包含文件夹，里面的内容会一起删除，且无法恢复。`
          : `确定删除选中的 ${selected.length} 项吗？删除后无法恢复。`;
      }
      openModal(modal);
      requestAnimationFrame(() => {
        const cancel = document.getElementById('file-delete-cancel');
        if (cancel) cancel.focus();
      });
    }

    function renderFileMessage(message, danger) {
      const list = document.getElementById('file-list');
      if (!list) return;
      const note = document.createElement('div');
      note.className = danger ? 'alert alert-danger' : 'file-empty-note';
      note.textContent = message;
      list.appendChild(note);
      syncFileActionState();
    }

    function renderColumnHead() {
      const head = document.createElement('div');
      head.className = 'file-row file-head';
      ['名称', '权限', '日期', '大小'].forEach(label => {
        const cell = document.createElement('span');
        cell.textContent = label;
        head.appendChild(cell);
      });
      return head;
    }

    function renderStatusRow(message, depth, danger) {
      const row = document.createElement('div');
      row.className = danger ? 'file-status is-danger' : 'file-status';
      row.dataset.depth = String(depth);
      row.style.paddingLeft = `${30 + depth * 18}px`;
      const text = document.createElement('span');
      text.className = 'file-status-text';
      text.textContent = message;
      row.appendChild(text);
      return row;
    }

    function renderTreeRow(entry, remotePath, depth, open, selected) {
      const row = document.createElement('div');
      const isDot = String(entry.name || '').startsWith('.');
      row.className = `file-row${selected ? ' is-selected' : ''}${isDot ? ' is-dot' : ''}`;
      row.dataset.path = remotePath;
      row.dataset.kind = entry.kind;
      const nameCell = document.createElement('div');
      nameCell.className = 'file-name-cell';
      nameCell.style.paddingLeft = `${depth * 18}px`;
      if (entry.kind === 'dir' || entry.kind === 'link') {
        nameCell.appendChild(fileTwistButton(open, remotePath));
      } else {
        const spacer = document.createElement('span');
        spacer.className = 'file-twist-spacer';
        nameCell.appendChild(spacer);
      }
      nameCell.append(fileKindIcon(entry.kind), fileEntryName(entry.name));
      const mode = document.createElement('span');
      mode.className = 'file-perm';
      mode.textContent = entry.mode || '';
      const date = document.createElement('span');
      date.className = 'file-date';
      date.textContent = entry.date || '';
      const size = document.createElement('span');
      size.className = 'file-size';
      size.textContent = formatEntrySize(entry.size);
      row.append(nameCell, mode, date, size);
      return row;
    }

    function findFileRow(list, remotePath) {
      if (!list || !remotePath) return null;
      return [...list.querySelectorAll('.file-row[data-path]')].find(row => row.dataset.path === remotePath) || null;
    }

    function entryVisible(entry) {
      return fileBrowser.showHidden || !String(entry.name || '').startsWith('.');
    }

    function appendBranch(container, parentPath, depth) {
      const deviceId = fileBrowser.deviceId;
      const cached = services.getCachedFileList(deviceId, parentPath);
      if (!cached) return;
      const selSet = selectionSet(deviceId);
      const expanded = expandedSet();
      const visible = cached.entries.filter(entryVisible);
      if (!visible.length) {
        if (parentPath !== DEFAULT_REMOTE_DIR) {
          const label = cached.entries.length ? '只有隐藏项' : '该目录为空';
          container.appendChild(renderStatusRow(label, depth, false));
        }
        return;
      }
      visible.forEach(entry => {
        const remotePath = joinRemotePath(parentPath, entry.name);
        let open = expanded.has(remotePath);
        const child = open ? services.getCachedFileList(deviceId, remotePath) : null;
        const loadingHere = fileBrowser.loadingPath === remotePath;
        const errorHere = Boolean(fileBrowser.error && fileBrowser.error.path === remotePath);
        if (open && !child && !loadingHere && !errorHere) {
          expanded.delete(remotePath);
          open = false;
        }
        container.appendChild(renderTreeRow(entry, remotePath, depth, open, selSet.has(remotePath)));
        if ((entry.kind !== 'dir' && entry.kind !== 'link') || !open) return;
        if (loadingHere && !child) {
          container.appendChild(renderStatusRow('正在读取...', depth + 1, false));
        } else if (errorHere && !child) {
          container.appendChild(renderStatusRow(fileBrowser.error.message, depth + 1, true));
        } else {
          appendBranch(container, remotePath, depth + 1);
        }
      });
    }

    function renderTree(options = {}) {
      const list = document.getElementById('file-list');
      syncHiddenToggle();
      if (!list || !fileBrowser.deviceId) return;
      const deviceId = fileBrowser.deviceId;
      const root = services.getCachedFileList(deviceId, DEFAULT_REMOTE_DIR);
      const active = activeSelectedEntry();
      const selectedPath = active ? active.remotePath : '';
      const previousScroll = list.scrollTop;
      let selectionAnchor = null;
      if (options.keepSelectionAnchor && selectedPath) {
        const selectedRow = findFileRow(list, selectedPath);
        if (selectedRow) selectionAnchor = selectedRow.offsetTop - list.scrollTop;
      }
      list.textContent = '';
      list.appendChild(renderColumnHead());
      if (!root) {
        if (fileBrowser.error && fileBrowser.error.path === DEFAULT_REMOTE_DIR) {
          renderFileMessage(fileBrowser.error.message, true);
        } else {
          showLoading(list, '正在读取目录...');
        }
        syncFileActionState();
        return;
      }
      if (!root.entries.length) {
        renderFileMessage('该目录为空', false);
        return;
      }
      if (!root.entries.some(entryVisible)) {
        renderFileMessage('只有隐藏项', false);
        return;
      }
      appendBranch(list, DEFAULT_REMOTE_DIR, 0);
      syncFileActionState();
      if (selectionAnchor != null) {
        const selectedRow = findFileRow(list, selectedPath);
        if (selectedRow) list.scrollTop = Math.max(0, selectedRow.offsetTop - selectionAnchor);
      } else {
        list.scrollTop = previousScroll;
      }
    }

    function nodeDepth(node) {
      if (node.classList.contains('file-status')) {
        return Number(node.dataset.depth) || 0;
      }
      const cell = node.querySelector('.file-name-cell');
      return cell ? Math.round(parseFloat(cell.style.paddingLeft) / 18) : 0;
    }

    function removeDescendants(row) {
      const depth = nodeDepth(row);
      let next = row.nextElementSibling;
      while (next && nodeDepth(next) > depth) {
        const following = next.nextElementSibling;
        next.remove();
        next = following;
      }
    }

    function setTwistOpen(row, open) {
      const twist = row.querySelector('.file-twist');
      if (!twist) return;
      twist.classList.toggle('is-open', open);
      twist.setAttribute('aria-label', open ? '折叠' : '展开');
    }

    // 展开、收起和单目录刷新只改该目录下的行。切换隐藏项或设备时重绘整棵树。
    function patchFolder(remotePath) {
      const list = document.getElementById('file-list');
      const row = findFileRow(list, remotePath);
      if (!row) return false;
      const open = expandedSet().has(remotePath);
      setTwistOpen(row, open);
      removeDescendants(row);
      if (!open) {
        syncFileActionState();
        return true;
      }
      const fragment = document.createDocumentFragment();
      const depth = nodeDepth(row);
      const cached = services.getCachedFileList(fileBrowser.deviceId, remotePath);
      if (fileBrowser.loadingPath === remotePath && !cached) {
        fragment.appendChild(renderStatusRow('正在读取...', depth + 1, false));
      } else if (fileBrowser.error && fileBrowser.error.path === remotePath && !cached) {
        fragment.appendChild(renderStatusRow(fileBrowser.error.message, depth + 1, true));
      } else {
        appendBranch(fragment, remotePath, depth + 1);
      }
      row.after(fragment);
      syncFileActionState();
      return true;
    }

    function syncHiddenToggle() {
      const button = document.getElementById('file-hidden');
      if (!button) return;
      const showing = fileBrowser.showHidden !== false;
      button.classList.toggle('is-on', showing);
      const label = showing ? '收起隐藏项' : '显示隐藏项';
      button.setAttribute('data-tip', label);
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', showing ? 'true' : 'false');
      refreshTip();
    }

    function showHiddenFor(deviceId) {
      return Boolean(deviceId && fileBrowser.hiddenMap[deviceId]);
    }

    function rememberShowHidden(deviceId, showing) {
      if (!deviceId) return;
      fileBrowser.hiddenMap[deviceId] = showing === true;
      services.loadConfig().then(config => {
        const map = Object.assign({}, config.fileHidden);
        map[deviceId] = showing === true;
        config.fileHidden = map;
        return services.saveConfig(config);
      }).catch(error => {
        console.error('保存隐藏项设置失败:', error);
      });
    }

    function renderFileDeviceTabs(devices, activeId) {
      const root = document.getElementById('file-device-tabs');
      if (!root) return;
      root.textContent = '';
      devices.forEach(device => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sub-tab-button';
        button.setAttribute('role', 'tab');
        button.dataset.deviceId = device.id;
        button.setAttribute('data-tip', `${device.connectionKind || '设备'} · ${device.id}`);
        button.setAttribute('data-tip-select', '');
        button.setAttribute('aria-selected', device.id === activeId ? 'true' : 'false');
        if (device.id === activeId) button.classList.add('active');
        const name = document.createElement('span');
        name.className = 'file-device-name';
        name.textContent = device.label;
        button.appendChild(name);
        root.appendChild(button);
      });
    }

    async function loadDirectory(remotePath, options = {}) {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) return;
      const listedPath = normalizeRemotePath(remotePath);
      const deferPaint = options.deferPaint === true;
      if (!options.refresh && services.getCachedFileList(deviceId, listedPath)) {
        if (fileBrowser.loadingPath && fileBrowser.loadingPath !== listedPath) return 'ok';
        if (fileBrowser.error && fileBrowser.error.path === listedPath) fileBrowser.error = null;
        fileBrowser.loadingPath = null;
        if (!deferPaint) renderTree();
        return 'ok';
      }
      const token = options.token || ++fileBrowser.requestId;
      fileBrowser.loadingPath = listedPath;
      if (fileBrowser.error && fileBrowser.error.path === listedPath) fileBrowser.error = null;
      if (!deferPaint) {
        const patching = listedPath !== DEFAULT_REMOTE_DIR && patchFolder(listedPath);
        if (!patching) renderTree();
      }
      try {
        await services.listRemoteFiles(deviceId, listedPath, {refresh: options.refresh === true});
        if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return 'cancelled';
        fileBrowser.loadingPath = null;
        if (deferPaint) return 'ok';
        if (listedPath !== DEFAULT_REMOTE_DIR && patchFolder(listedPath)) return 'ok';
        renderTree();
        return 'ok';
      } catch (error) {
        if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return 'cancelled';
        fileBrowser.loadingPath = null;
        fileBrowser.error = {path: listedPath, message: error.message || '读取目录失败'};
        if (deferPaint) return 'error';
        if (listedPath !== DEFAULT_REMOTE_DIR && patchFolder(listedPath)) return 'error';
        renderTree();
        return 'error';
      }
    }

    function toggleExpand(remotePath) {
      const now = Date.now();
      if (fileBrowser.lastTogglePath === remotePath && now - fileBrowser.lastToggleAt < 300) return;
      fileBrowser.lastTogglePath = remotePath;
      fileBrowser.lastToggleAt = now;
      const expanded = expandedSet();
      if (expanded.has(remotePath)) {
        expanded.delete(remotePath);
        if (!patchFolder(remotePath)) renderTree();
        return;
      }
      expanded.add(remotePath);
      loadDirectory(remotePath);
    }

    function ensureFileList() {
      if (!isFilesTabActive() || !fileBrowser.deviceId) return;
      loadDirectory(DEFAULT_REMOTE_DIR);
    }

    async function refreshPaths(paths) {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) return;
      const token = ++fileBrowser.requestId;
      let failed = null;
      for (const remotePath of paths) {
        if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return;
        const result = await loadDirectory(remotePath, {refresh: true, token, deferPaint: true});
        if (result === 'cancelled') return;
        if (result === 'error' && !failed) failed = fileBrowser.error;
      }
      if (token !== fileBrowser.requestId || fileBrowser.deviceId !== deviceId) return;
      fileBrowser.loadingPath = null;
      renderTree();
      if (failed) throw new Error(failed.message || '读取目录失败');
    }

    async function refreshSelection() {
      await refreshPaths(refreshTargetPaths(selectedEntries(), expandedSet()));
    }

    function syncFileDevices(preferredId) {
      const snapshot = services.getDeviceSnapshot();
      const devices = deviceLabels(snapshot.devices || []);
      services.retainFileListCache(devices.map(device => device.id));
      if (!devices.length) {
        fileBrowser.deviceId = null;
        fileBrowser.renderKey = '';
        renderFileDeviceTabs([], null);
        setFilePanels(false);
        syncFileActionState();
        return;
      }

      const ids = new Set(devices.map(device => device.id));
      let deviceId = preferredId || fileBrowser.deviceId;
      if (!deviceId || !ids.has(deviceId)) {
        deviceId = ids.has(snapshot.selectedId) ? snapshot.selectedId : devices[0].id;
      }
      const deviceChanged = deviceId !== fileBrowser.deviceId;
      fileBrowser.deviceId = deviceId;

      const renderKey = devices.map(device => [
        device.id,
        device.label,
        device.id === snapshot.selectedId ? '1' : '0',
        device.id === deviceId ? '1' : '0'
      ].join('~')).join('|');
      if (renderKey !== fileBrowser.renderKey) {
        fileBrowser.renderKey = renderKey;
        renderFileDeviceTabs(devices, deviceId);
      }
      setFilePanels(true);
      if (deviceChanged) {
        fileBrowser.showHidden = showHiddenFor(deviceId);
        renderTree();
      }
      if (isFilesTabActive() && (deviceChanged || !services.getCachedFileList(deviceId, DEFAULT_REMOTE_DIR))) {
        ensureFileList();
      }
    }

    function runFileAction(button, task) {
      return runBusy(button, task).catch(error => {
        showToast(error.message || '操作失败', 2200);
      });
    }

    function closeFileMenu() {
      const menu = document.getElementById('file-context-menu');
      if (!menu) return;
      menu.hidden = true;
      const branch = menu.querySelector('.file-menu-branch');
      if (branch) branch.classList.remove('is-open');
    }

    function openFileMenu(x, y) {
      const menu = document.getElementById('file-context-menu');
      if (!menu) return;
      const selectedCount = selectedEntries().length;
      const hasSelected = selectedCount > 0;
      const isMulti = selectedCount > 1;
      const hasDevice = Boolean(fileBrowser.deviceId);
      const create = menu.querySelector('[data-action="new"]');
      const createFile = menu.querySelector('[data-action="new-file"]');
      const createDir = menu.querySelector('[data-action="new-dir"]');
      const download = menu.querySelector('[data-action="download"]');
      const upload = menu.querySelector('[data-action="upload"]');
      const remove = menu.querySelector('[data-action="delete"]');
      if (create) create.disabled = !hasDevice || isMulti;
      if (createFile) createFile.disabled = !hasDevice || isMulti;
      if (createDir) createDir.disabled = !hasDevice || isMulti;
      if (download) download.disabled = !hasSelected;
      if (upload) upload.disabled = !hasDevice || isMulti;
      if (remove) remove.disabled = !hasSelected;
      const branch = menu.querySelector('.file-menu-branch');
      if (branch) branch.classList.remove('is-open');
      const submenu = menu.querySelector('.file-submenu');
      if (submenu) submenu.classList.remove('is-flip');
      menu.hidden = false;
      const left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
      const top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      blurSubInput();
      focusOverlaySurface(menu);
    }

    function copyPlainText(text) {
      if (typeof utools !== 'undefined' && typeof utools.copyText === 'function') {
        utools.copyText(text);
        return;
      }
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }

    async function chooseDownloadPlan(localDir, entries) {
      const inspected = await services.inspectDownloadTargets(localDir, entries);
      let mode = 'replace';
      if (inspected.conflicts.length) {
        mode = await openUploadConflictModal(
          downloadConflictMessage(inspected.conflicts),
          uploadConflictAction(inspected.conflicts),
          '下载'
        );
        if (!mode) return null;
      }
      return planDownloadNames(entries, inspected.existingNames, mode);
    }

    function downloadSelected() {
      const deviceId = fileBrowser.deviceId;
      const selected = pruneNestedEntries(selectedEntries());
      if (!deviceId || !selected.length) {
        showToast('请先选择文件');
        return;
      }
      let localDir;
      try {
        localDir = services.pickFileDownloadDir();
      } catch (error) {
        showToast(error.message || '下载失败', 2200);
        return;
      }
      if (!localDir) return;
      chooseDownloadPlan(localDir, selected).then(plan => {
        if (!plan || !plan.length) return;
        return runFileAction(document.getElementById('file-pull'), async () => {
          await services.downloadRemoteEntries(deviceId, localDir, plan);
          showToast(plan.length === 1 ? '已下载到电脑' : `已下载 ${plan.length} 项到电脑`);
        });
      }).catch(error => {
        showToast(error.message || '下载失败', 2200);
      });
    }

    function revealHiddenNames(names) {
      if (fileBrowser.showHidden || !fileBrowser.deviceId) return;
      if (![...names].some(name => String(name || '').startsWith('.'))) return;
      fileBrowser.showHidden = true;
      rememberShowHidden(fileBrowser.deviceId, true);
    }

    function closeUploadConflictModal(mode) {
      const modal = document.getElementById('file-upload-modal');
      if (modal) modal.hidden = true;
      const resolve = fileBrowser.uploadResolve;
      fileBrowser.uploadResolve = null;
      if (resolve) resolve(mode || null);
    }

    function openUploadConflictModal(message, actionLabel, title) {
      const modal = document.getElementById('file-upload-modal');
      const text = document.getElementById('file-upload-message');
      const replace = document.getElementById('file-upload-replace');
      const heading = document.getElementById('file-upload-title');
      if (!modal || !text) return Promise.resolve(null);
      text.textContent = message;
      if (heading) heading.textContent = title || '上传';
      if (replace) replace.textContent = actionLabel || '覆盖';
      openModal(modal);
      return new Promise(resolve => {
        fileBrowser.uploadResolve = resolve;
        requestAnimationFrame(() => {
          const cancel = document.getElementById('file-upload-cancel');
          if (cancel) cancel.focus();
        });
      });
    }

    async function chooseUploadPlan(deviceId, remoteDir, items) {
      const listed = await services.listRemoteFiles(deviceId, remoteDir, {refresh: true});
      renderTree();
      const existing = listed.entries.map(entry => entry.name);
      const existingSet = new Set(existing);
      const conflicts = items.filter(item => item.name && existingSet.has(item.name) && !skipLocalName(item.name));
      let mode = 'replace';
      if (conflicts.length) {
        const copyPlan = planUploadNames(items, existing, 'copy');
        const copyNames = new Map(copyPlan.map(item => [item.localPath, item.remoteName]));
        const described = conflicts.map(item => ({
          name: item.name,
          copyName: copyNames.get(item.localPath),
          directory: item.directory
        }));
        mode = await openUploadConflictModal(uploadConflictMessage(described), uploadConflictAction(described));
        if (!mode) return null;
      }
      return planUploadNames(items, existing, mode);
    }

    function uploadSelected() {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) {
        showToast('没有找到已连接的设备。');
        return;
      }
      const remoteDir = uploadDirectory();
      Promise.resolve().then(() => services.pickFileUploadPaths()).then(items => {
        if (!items || !items.length) return;
        return chooseUploadPlan(deviceId, remoteDir, items).then(plan => {
          if (!plan || !plan.length) return;
          return runFileAction(document.getElementById('file-push'), async () => {
            let names = [];
            try {
              names = await services.uploadLocalFilesToDir(deviceId, remoteDir, plan);
            } catch (error) {
              names = error.uploadedNames || [];
              if (names.length) {
                revealHiddenNames(names);
                if (remoteDir !== DEFAULT_REMOTE_DIR) expandedSet().add(remoteDir);
                await loadDirectory(remoteDir, {refresh: true});
              }
              throw error;
            }
            revealHiddenNames(names);
            showToast('已上传到手机');
            if (remoteDir !== DEFAULT_REMOTE_DIR) expandedSet().add(remoteDir);
            await loadDirectory(remoteDir, {refresh: true});
          });
        });
      }).catch(error => {
        showToast(error.message || '上传失败', 2200);
      });
    }

    function scrollRowIntoList(row) {
      const list = document.getElementById('file-list');
      if (!list || !row || !list.contains(row)) return;
      const head = list.querySelector('.file-head');
      const headHeight = head ? head.getBoundingClientRect().height : 0;
      const listRect = list.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const room = Math.max(0, listRect.height - headHeight - rowRect.height);
      const gap = Math.min(72, Math.floor(room / 2));
      const viewTop = listRect.top + headHeight + gap;
      const viewBottom = listRect.bottom - gap;
      if (rowRect.top < viewTop) list.scrollTop -= viewTop - rowRect.top;
      else if (rowRect.bottom > viewBottom) list.scrollTop += rowRect.bottom - viewBottom;
    }

    function revealSelection() {
      const selected = activeSelectedEntry();
      if (!selected) return;
      const list = document.getElementById('file-list');
      if (!list) return;
      let row = findFileRow(list, selected.remotePath);
      if (!row) {
        const expanded = expandedSet();
        let cursor = selected.parent;
        while (cursor && cursor !== DEFAULT_REMOTE_DIR) {
          expanded.add(cursor);
          cursor = parentRemotePath(cursor);
        }
        renderTree();
        row = findFileRow(list, selected.remotePath);
      }
      if (row) scrollRowIntoList(row);
    }

    function selectSingleRow(remotePath) {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) return;
      const selSet = selectionSet(deviceId);
      selSet.clear();
      if (remotePath) {
        selSet.add(remotePath);
        fileBrowser.selectionAnchor[deviceId] = remotePath;
      } else {
        delete fileBrowser.selectionAnchor[deviceId];
      }
      paintFileSelection();
    }

    function toggleFileRow(remotePath) {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId || !remotePath) return;
      const selSet = selectionSet(deviceId);
      if (selSet.has(remotePath)) selSet.delete(remotePath);
      else selSet.add(remotePath);
      fileBrowser.selectionAnchor[deviceId] = remotePath;
      paintFileSelection();
    }

    function selectRangeTo(remotePath, additive) {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId || !remotePath) return;
      const visiblePaths = getVisibleRowPaths();
      const toIndex = visiblePaths.indexOf(remotePath);
      const anchor = fileBrowser.selectionAnchor[deviceId];
      const fromIndex = anchor ? visiblePaths.indexOf(anchor) : -1;
      if (toIndex < 0 || fromIndex < 0) {
        if (additive) toggleFileRow(remotePath);
        else selectSingleRow(remotePath);
        return;
      }
      const start = Math.min(fromIndex, toIndex);
      const end = Math.max(fromIndex, toIndex);
      const selSet = selectionSet(deviceId);
      if (!additive) selSet.clear();
      for (let i = start; i <= end; i += 1) {
        selSet.add(visiblePaths[i]);
      }
      paintFileSelection();
    }

    function selectAllVisible(forceSelect) {
      const deviceId = fileBrowser.deviceId;
      if (!deviceId) return;
      const visiblePaths = getVisibleRowPaths();
      if (!visiblePaths.length) return;
      const selSet = selectionSet(deviceId);
      const allSelected = visiblePaths.every(item => selSet.has(item));
      if (!forceSelect && allSelected) {
        selSet.clear();
        delete fileBrowser.selectionAnchor[deviceId];
      } else {
        visiblePaths.forEach(item => selSet.add(item));
        fileBrowser.selectionAnchor[deviceId] = visiblePaths[visiblePaths.length - 1];
      }
      paintFileSelection();
    }

    function clearFileSelection() {
      const deviceId = fileBrowser.deviceId;
      if (deviceId) {
        selectionSet(deviceId).clear();
        delete fileBrowser.selectionAnchor[deviceId];
      }
      paintFileSelection();
    }

    function paintFileSelection() {
      const rows = document.getElementById('file-list');
      if (!rows) return;
      const selSet = selectionSet();
      rows.querySelectorAll('.file-row[data-path]').forEach(row => {
        row.classList.toggle('is-selected', selSet.has(row.dataset.path));
      });
      syncFileActionState();
    }

    function forgetSelectionUnder(deviceId, remotePaths) {
      const selSet = selectionSet(deviceId);
      remotePaths.forEach(target => {
        [...selSet].forEach(item => {
          if (item === target || item.startsWith(`${target}/`)) selSet.delete(item);
        });
        const anchor = fileBrowser.selectionAnchor[deviceId];
        if (anchor && (anchor === target || anchor.startsWith(`${target}/`))) {
          delete fileBrowser.selectionAnchor[deviceId];
        }
      });
    }

    let deselectTimer = 0;

    const tabs = document.getElementById('file-device-tabs');
    if (tabs) {
      tabs.addEventListener('click', event => {
        const button = event.target.closest('[data-device-id]');
        if (!button || !tabs.contains(button)) return;
        const deviceId = button.dataset.deviceId;
        if (!deviceId || deviceId === fileBrowser.deviceId) return;
        fileBrowser.renderKey = '';
        syncFileDevices(deviceId);
      });
    }

    const list = document.getElementById('file-list');
    if (list) {
      list.addEventListener('click', event => {
        const twist = event.target.closest('.file-twist');
        if (twist && list.contains(twist)) {
          toggleExpand(twist.dataset.path);
          return;
        }
        const row = event.target.closest('.file-row[data-path]');
        if (!row || !list.contains(row) || event.detail > 1) return;
        const rowPath = row.dataset.path;
        clearTimeout(deselectTimer);
        if (event.shiftKey) {
          selectRangeTo(rowPath, event.metaKey || event.ctrlKey);
          return;
        }
        if (event.metaKey || event.ctrlKey) {
          toggleFileRow(rowPath);
          return;
        }
        const deviceId = fileBrowser.deviceId;
        const selSet = selectionSet(deviceId);
        if (selSet.size === 1 && selSet.has(rowPath)) {
          deselectTimer = setTimeout(() => {
            const current = selectionSet(deviceId);
            if (fileBrowser.deviceId === deviceId && current.size === 1 && current.has(rowPath)) {
              clearFileSelection();
            }
          }, 280);
          return;
        }
        selectSingleRow(rowPath);
      });
      list.addEventListener('dblclick', event => {
        clearTimeout(deselectTimer);
        if (event.target.closest('.file-twist')) return;
        const row = event.target.closest('.file-row[data-path]');
        if (!row || !list.contains(row)) return;
        if (row.dataset.kind !== 'dir' && row.dataset.kind !== 'link') return;
        toggleExpand(row.dataset.path);
      });
      list.addEventListener('contextmenu', event => {
        if (!fileBrowser.deviceId || !list.contains(event.target)) return;
        event.preventDefault();
        const row = event.target.closest('.file-row[data-path]');
        if (row && list.contains(row) && !selectionSet().has(row.dataset.path)) {
          selectSingleRow(row.dataset.path);
        }
        openFileMenu(event.clientX, event.clientY);
      });
      list.addEventListener('scroll', closeFileMenu);
    }

    document.addEventListener('keydown', event => {
      if (!isFilesTabActive() || !fileBrowser.deviceId) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (String(event.key || '').toLowerCase() !== 'a') return;
      if (document.querySelector('.app-modal:not([hidden])')) return;
      const target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      selectAllVisible(true);
    });

    const filesTab = document.querySelector('.tab-button[data-tab="files"]');
    if (filesTab) {
      filesTab.addEventListener('click', () => {
        setTimeout(() => {
          if (!isFilesTabActive()) return;
          ensureFileList();
        }, 0);
      });
    }

    document.getElementById('file-mkdir').addEventListener('click', () => openFileMkdirModal('dir'));
    const mkdirModal = document.getElementById('file-mkdir-modal');
    const mkdirInput = document.getElementById('file-mkdir-name');
    const mkdirConfirm = document.getElementById('file-mkdir-confirm');
    if (mkdirModal && mkdirInput && mkdirConfirm) {
      mkdirInput.addEventListener('input', () => {
        mkdirConfirm.disabled = !mkdirInput.value.trim();
      });
      mkdirInput.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter' && !mkdirConfirm.disabled) mkdirConfirm.click();
      });
      registerEscapeHandler('file-mkdir-modal', closeFileMkdirModal);
      document.getElementById('file-mkdir-cancel').addEventListener('click', closeFileMkdirModal);
      mkdirModal.querySelector('[data-mkdir-dismiss]').addEventListener('click', closeFileMkdirModal);
      mkdirConfirm.addEventListener('click', () => {
        const deviceId = fileBrowser.deviceId;
        const parent = uploadDirectory();
        const name = mkdirInput.value.trim();
        if (!deviceId || !name) return;
        let remotePath;
        try {
          remotePath = joinRemotePath(parent, name);
        } catch (error) {
          showToast(error.message || '非法文件名');
          return;
        }
        const cached = services.getCachedFileList(deviceId, parent);
        if (cached && cached.entries.some(entry => entry.name === name)) {
          showToast('这个名称已经存在');
          return;
        }
        runFileAction(mkdirConfirm, async () => {
          const creatingFile = fileBrowser.createKind === 'file';
          if (creatingFile) await services.createRemoteFile(deviceId, remotePath);
          else await services.ensureRemoteDir(deviceId, remotePath);
          closeFileMkdirModal();
          revealHiddenNames([name]);
          const selSet = selectionSet(deviceId);
          selSet.clear();
          selSet.add(remotePath);
          fileBrowser.selectionAnchor[deviceId] = remotePath;
          if (parent !== DEFAULT_REMOTE_DIR) expandedSet().add(parent);
          await loadDirectory(parent, {refresh: true});
          showToast(creatingFile ? '已新建文件' : '已新建文件夹');
        });
      });
    }

    const uploadModal = document.getElementById('file-upload-modal');
    if (uploadModal) {
      registerEscapeHandler('file-upload-modal', () => closeUploadConflictModal(null));
      document.getElementById('file-upload-cancel').addEventListener('click', () => closeUploadConflictModal(null));
      document.getElementById('file-upload-copy').addEventListener('click', () => closeUploadConflictModal('copy'));
      document.getElementById('file-upload-replace').addEventListener('click', () => closeUploadConflictModal('replace'));
      uploadModal.querySelector('[data-file-upload-dismiss]').addEventListener('click', () => closeUploadConflictModal(null));
    }

    document.getElementById('file-delete').addEventListener('click', openFileDeleteModal);
    const deleteModal = document.getElementById('file-delete-modal');
    if (deleteModal) {
      registerEscapeHandler('file-delete-modal', closeFileDeleteModal);
      document.getElementById('file-delete-cancel').addEventListener('click', closeFileDeleteModal);
      deleteModal.querySelector('[data-file-delete-dismiss]').addEventListener('click', closeFileDeleteModal);
      document.getElementById('file-delete-confirm').addEventListener('click', () => {
        const pending = Array.isArray(fileBrowser.pendingDelete) ? fileBrowser.pendingDelete : [];
        const deviceId = fileBrowser.deviceId;
        if (!pending.length || !deviceId) return;
        const pendingPaths = pending.map(item => item.remotePath);
        runFileAction(document.getElementById('file-delete-confirm'), async () => {
          let removedPaths = [];
          try {
            removedPaths = await services.removeRemoteEntries(deviceId, pendingPaths);
          } catch (error) {
            removedPaths = Array.isArray(error.removedPaths) ? error.removedPaths : [];
            if (removedPaths.length) {
              closeFileDeleteModal();
              forgetSelectionUnder(deviceId, removedPaths);
              removedPaths.forEach(item => forgetExpandedUnder(item));
              const parents = [...new Set(removedPaths.map(item => parentRemotePath(item)))];
              await refreshPaths(parents);
            }
            throw error;
          }
          closeFileDeleteModal();
          forgetSelectionUnder(deviceId, removedPaths);
          removedPaths.forEach(item => forgetExpandedUnder(item));
          const parents = [...new Set(pending.map(item => item.parent))];
          await refreshPaths(parents);
          showToast(removedPaths.length === 1 ? '已删除' : `已删除 ${removedPaths.length} 项`);
        });
      });
    }

    document.getElementById('file-refresh').addEventListener('click', () => {
      runFileAction(document.getElementById('file-refresh'), () => refreshSelection());
    });
    document.getElementById('file-locate').addEventListener('click', revealSelection);
    const hiddenToggle = document.getElementById('file-hidden');
    if (hiddenToggle) {
      hiddenToggle.addEventListener('click', () => {
        fileBrowser.showHidden = !fileBrowser.showHidden;
        rememberShowHidden(fileBrowser.deviceId, fileBrowser.showHidden);
        renderTree({keepSelectionAnchor: true});
      });
    }
    const clearSelectionBtn = document.getElementById('file-clear-selection');
    if (clearSelectionBtn) {
      clearSelectionBtn.addEventListener('click', clearFileSelection);
    }
    document.getElementById('file-pull').addEventListener('click', downloadSelected);
    document.getElementById('file-push').addEventListener('click', uploadSelected);

    const fileMenu = document.getElementById('file-context-menu');
    if (fileMenu) {
      const branch = fileMenu.querySelector('.file-menu-branch');
      if (branch) {
        branch.addEventListener('mouseenter', () => {
          const trigger = branch.querySelector('[data-action="new"]');
          if (trigger && trigger.disabled) return;
          branch.classList.add('is-open');
          const submenu = branch.querySelector('.file-submenu');
          if (!submenu) return;
          submenu.classList.remove('is-flip');
          const rect = branch.getBoundingClientRect();
          if (rect.right + submenu.offsetWidth > window.innerWidth - 8) submenu.classList.add('is-flip');
        });
        branch.addEventListener('mouseleave', () => branch.classList.remove('is-open'));
      }
      fileMenu.addEventListener('contextmenu', event => event.preventDefault());
      fileMenu.addEventListener('click', event => {
        const item = event.target.closest('[data-action]');
        if (!item || item.disabled || item.dataset.action === 'new') return;
        const action = item.dataset.action;
        closeFileMenu();
        if (action === 'new-file') openFileMkdirModal('file');
        else if (action === 'new-dir') openFileMkdirModal('dir');
        else if (action === 'download') downloadSelected();
        else if (action === 'upload') uploadSelected();
        else if (action === 'delete') openFileDeleteModal();
        else if (action === 'refresh') runFileAction(document.getElementById('file-refresh'), () => refreshSelection());
        else if (action === 'copy-path') {
          const selected = selectedEntries();
          if (!selected.length) {
            copyPlainText(DEFAULT_REMOTE_DIR);
            showToast('已复制路径');
          } else if (selected.length === 1) {
            copyPlainText(selected[0].remotePath);
            showToast('已复制路径');
          } else {
            copyPlainText(selected.map(entry => entry.remotePath).join('\n'));
            showToast(`已复制 ${selected.length} 条路径`);
          }
        }
      });
      document.addEventListener('mousedown', event => {
        if (fileMenu.hidden || fileMenu.contains(event.target)) return;
        closeFileMenu();
      });
      registerEscapeHandler('file-context-menu', closeFileMenu);
    }

    syncHandler = syncFileDevices;
    syncFileActionState();
  }

  global.AndroBoxFilesUI = {
    mountFileManager,
    syncFileDevices: (...args) => syncHandler(...args)
  };
})(window);
