const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createMockElement(id, {classes = [], hidden = true, dialog = null} = {}) {
  const attrs = new Map();
  let focusCalls = [];
  const el = {
    id,
    hidden,
    classList: {
      contains: name => classes.includes(name)
    },
    hasAttribute: name => attrs.has(name),
    setAttribute: (name, value) => attrs.set(name, String(value)),
    getAttribute: name => attrs.get(name),
    querySelector: selector => (selector === '.app-modal-dialog' ? dialog : null),
    focus: opts => focusCalls.push(opts),
    get focusCalls() {
      return focusCalls;
    }
  };
  return el;
}

function createHarness() {
  const elements = new Map();
  const listeners = new Map();
  let blurCount = 0;

  const mockWindow = {
    services: {
      subInputBlur() {
        blurCount += 1;
        return true;
      }
    },
    addEventListener(type, fn, capture) {
      const key = `${type}:${Boolean(capture)}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    }
  };

  const mockDocument = {
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelector(selector) {
      if (selector === '.app-modal:not([hidden])') {
        for (const el of elements.values()) {
          if (el.classList.contains('app-modal') && !el.hidden) return el;
        }
      }
      return null;
    }
  };

  const context = vm.createContext({
    window: mockWindow,
    document: mockDocument,
    Date
  });

  const src = fs.readFileSync(path.join(__dirname, '../src/script/ui-utils.js'), 'utf8');
  vm.runInContext(src, context);

  function dispatch(type, props = {}) {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const event = Object.assign({
      key: '',
      keyCode: 0,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        immediateStopped = true;
      }
    }, props);

    const list = listeners.get(`${type}:${Boolean(props._capture ?? true)}`) || [];
    for (const fn of list) {
      fn(event);
      if (immediateStopped) break;
    }
    return {defaultPrevented, propagationStopped, immediateStopped};
  }

  function dispatchWindow(type) {
    const list = listeners.get(`${type}:false`) || [];
    for (const fn of list) fn({});
  }

  return {
    ui: mockWindow.AndroBoxUI,
    elements,
    dispatch,
    dispatchWindow,
    getBlurCount: () => blurCount
  };
}

test('openModal unhides modal, blurs subInput, and focuses dialog', () => {
  const {ui, elements, getBlurCount} = createHarness();
  const dialog = createMockElement('dialog', {hidden: false});
  const modal = createMockElement('wireless-pair-modal', {classes: ['app-modal'], hidden: true, dialog});
  elements.set(modal.id, modal);

  ui.openModal(modal);

  assert.equal(modal.hidden, false);
  assert.equal(getBlurCount(), 1);
  assert.equal(dialog.getAttribute('tabindex'), '-1');
  assert.equal(dialog.focusCalls.length, 1);
  assert.equal(dialog.focusCalls[0].preventScroll, true);
});

test('Escape closes open modal and blocks keydown/repeat/keyup from reaching uTools, then lets next Escape pass through', () => {
  const {ui, elements, dispatch} = createHarness();
  const dialog = createMockElement('dialog', {hidden: false});
  const modal = createMockElement('yadb-download-modal', {classes: ['app-modal'], hidden: true, dialog});
  elements.set(modal.id, modal);

  let closed = 0;
  const unregister = ui.registerEscapeHandler(modal.id, () => {
    closed += 1;
    modal.hidden = true;
  });

  ui.openModal(modal);

  // 1. keydown closes modal and stops propagation immediately
  const down = dispatch('keydown', {key: 'Escape', keyCode: 27});
  assert.equal(closed, 1);
  assert.equal(modal.hidden, true);
  assert.equal(down.defaultPrevented, true);
  assert.equal(down.propagationStopped, true);
  assert.equal(down.immediateStopped, true);

  // 2. held repeat keydown before keyup is also suppressed
  const repeatDown = dispatch('keydown', {key: 'Escape', keyCode: 27, repeat: true});
  assert.equal(repeatDown.defaultPrevented, true);
  assert.equal(repeatDown.propagationStopped, true);
  assert.equal(repeatDown.immediateStopped, true);

  // 3. matching keyup is suppressed so uTools does not close the plugin
  const up = dispatch('keyup', {key: 'Escape', keyCode: 27});
  assert.equal(up.defaultPrevented, true);
  assert.equal(up.propagationStopped, true);
  assert.equal(up.immediateStopped, true);

  // 4. subsequent fresh Escape with no modal open passes through normally
  const nextDown = dispatch('keydown', {key: 'Escape', keyCode: 27});
  assert.equal(nextDown.defaultPrevented, false);
  assert.equal(nextDown.propagationStopped, false);
  assert.equal(nextDown.immediateStopped, false);

  unregister();
});

test('Escape prioritizes open modal over open context menu', () => {
  const {ui, elements, dispatch} = createHarness();
  const menu = createMockElement('file-context-menu', {classes: ['file-menu'], hidden: false});
  const modal = createMockElement('file-delete-modal', {classes: ['app-modal'], hidden: false});
  elements.set(menu.id, menu);
  elements.set(modal.id, modal);

  const order = [];
  ui.registerEscapeHandler(menu.id, () => {
    order.push('menu');
    menu.hidden = true;
  });
  ui.registerEscapeHandler(modal.id, () => {
    order.push('modal');
    modal.hidden = true;
  });

  dispatch('keydown', {key: 'Escape', keyCode: 27});
  dispatch('keyup', {key: 'Escape', keyCode: 27});
  assert.deepEqual(order, ['modal']);
  assert.equal(modal.hidden, true);
  assert.equal(menu.hidden, false);

  dispatch('keydown', {key: 'Escape', keyCode: 27});
  dispatch('keyup', {key: 'Escape', keyCode: 27});
  assert.deepEqual(order, ['modal', 'menu']);
  assert.equal(menu.hidden, true);
});

test('escConsumed resets on window blur and on fresh non-repeat Escape if keyup was missed', () => {
  const {ui, elements, dispatch, dispatchWindow} = createHarness();
  const modal = createMockElement('wireless-delete-modal', {classes: ['app-modal'], hidden: true});
  elements.set(modal.id, modal);

  ui.registerEscapeHandler(modal.id, () => {
    modal.hidden = true;
  });

  // Case 1: blur clears escConsumed so a subsequent stray keyup is not intercepted
  ui.openModal(modal);
  dispatch('keydown', {key: 'Escape', keyCode: 27});
  assert.equal(modal.hidden, true);
  dispatchWindow('blur');
  const upAfterBlur = dispatch('keyup', {key: 'Escape', keyCode: 27});
  assert.equal(upAfterBlur.defaultPrevented, false);

  // Case 2: if keyup is missed, next fresh non-repeat Escape with no modal open passes through
  ui.openModal(modal);
  dispatch('keydown', {key: 'Escape', keyCode: 27});
  assert.equal(modal.hidden, true);
  const freshDown = dispatch('keydown', {key: 'Escape', keyCode: 27, repeat: false});
  assert.equal(freshDown.defaultPrevented, false);
});
