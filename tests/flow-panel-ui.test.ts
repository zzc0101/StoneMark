import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const panelSource = readFileSync('src/desktop/flow-panel.js', 'utf8');
const shellSource = readFileSync('src/desktop/shell.html', 'utf8');

class Element {
  id = '';
  value = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  inert = false;
  dataset: Record<string, string> = {};
  listeners = new Map<string, Function[]>();
  children: Element[] = [];
  onclick?: () => unknown;
  onchange?: () => unknown;
  className = '';

  constructor(id = '') { this.id = id; }
  addEventListener(name: string, listener: Function) {
    this.listeners.set(name, [...(this.listeners.get(name) || []), listener]);
  }
  append(...children: Element[]) { this.children.push(...children); }
  replaceChildren(...children: Element[]) { this.children = children; }
  querySelectorAll() { return []; }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  close() { this.open = false; }
  showModal() { this.open = true; }
}

function createPanel() {
  const ids = [...shellSource.matchAll(/id="([^"]+)"/gu)].map(match => match[1]!);
  const elements = new Map(ids.map(id => [id, new Element(id)]));
  let onRecordingState: ((state: any) => void) | undefined;
  const document: any = {
    activeElement: new Element('prior-focus'),
    querySelector: (selector: string) => elements.get(selector.slice(1)) || null,
    createElement: (tag: string) => new Element(tag),
  };
  const window: any = {
    stonemarkDesktop: {
      onRecordingState: (callback: (state: any) => void) => { onRecordingState = callback; },
      recordingState: async () => ({ status: 'idle', elapsedMs: 0, error: null }),
    },
    stonemarkFlowContext: () => ({ workspaceId: 'ws-flow-panel' }),
    addEventListener() {},
  };
  runInNewContext(panelSource, {
    window,
    document,
    Promise,
    Map,
    Set,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    confirm: () => true,
  });
  assert.ok(onRecordingState, '面板应注册录制状态监听');
  return { elements, onRecordingState: onRecordingState! };
}

test('录制面板显示自动暂停原因，并区分手动暂停、标注暂停与恢复停止', async () => {
  const { elements, onRecordingState } = createPanel();
  const status = elements.get('recording-status')!;
  const pause = elements.get('record-pause')!;
  const resume = elements.get('record-resume')!;
  const stop = elements.get('record-stop')!;
  const record = elements.get('record')!;
  await Promise.resolve();

  onRecordingState({ status: 'paused', pauseReason: 'user', error: '流程入口与选定修订不一致', elapsedMs: 1200 });
  assert.match(status.textContent, /自动暂停/u);
  assert.match(status.textContent, /流程入口与选定修订不一致/u);
  assert.doesNotMatch(status.textContent, /手动暂停/u);
  assert.equal(pause.hidden, true);
  assert.equal(resume.hidden, false);
  assert.equal(stop.hidden, false);

  onRecordingState({ status: 'recording', flow: { steps: [{}, {}] }, elapsedMs: 1250 });
  assert.equal(status.textContent, '录制中 · 2 步');
  assert.doesNotMatch(status.textContent, /流程入口与选定修订不一致/u);

  onRecordingState({ status: 'paused', pauseReason: 'user', elapsedMs: 1300 });
  assert.equal(status.textContent, '已暂停 · 手动暂停');
  onRecordingState({ status: 'paused', pauseReason: 'annotation', elapsedMs: 1400 });
  assert.equal(status.textContent, '已暂停 · 标注期间');

  onRecordingState({ status: 'recording', flow: { steps: [{}, {}] }, elapsedMs: 1500 });
  assert.equal(status.textContent, '录制中 · 2 步');
  assert.equal(pause.hidden, false);
  assert.equal(resume.hidden, true);
  assert.equal(stop.hidden, false);

  onRecordingState({ status: 'stopped', elapsedMs: 1500 });
  assert.equal(status.textContent, '已停止');
  assert.equal(stop.hidden, true);
  assert.equal(record.hidden, false);
  onRecordingState({ status: 'idle', elapsedMs: 0 });
  assert.equal(status.textContent, '未录制');
});
