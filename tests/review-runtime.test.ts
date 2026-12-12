import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceReviewCaptureAfterSave,
  parseReviewSelection,
  pngDimensions,
  locatorScript,
  shouldContinueReviewCapture,
  stableIdMatchStatus,
  targetFromSelection,
  type ReviewCaptureSessionState,
} from '../src/desktop/review-runtime.js';

test('区域选择要求有限且完整落在归一化画布内',()=>{
  assert.deepEqual(parseReviewSelection({kind:'region',rect:{x:.1,y:.2,width:.3,height:.4}},false),{kind:'region',rect:{x:.1,y:.2,width:.3,height:.4}});
  assert.throws(()=>parseReviewSelection({kind:'region',rect:{x:.8,y:.2,width:.3,height:.4}},false),/截图区域/);
  assert.throws(()=>parseReviewSelection({kind:'region',rect:{x:NaN,y:0,width:1,height:1}},false),/截图区域/);
  assert.throws(()=>parseReviewSelection({kind:'region',rect:{x:0,y:0,width:1,height:1},unexpected:true},false),/字段/);
});

test('截图 PNG 头尺寸校验限制像素面积',()=>{
  const png=Buffer.alloc(24); Buffer.from('89504e470d0a1a0a','hex').copy(png); png.write('IHDR',12,'ascii'); png.writeUInt32BE(800,16); png.writeUInt32BE(600,20);
  assert.deepEqual(pngDimensions(png),{width:800,height:600});
  png.writeUInt32BE(10000,16); png.writeUInt32BE(10000,20); assert.throws(()=>pngDimensions(png),/尺寸/);
});

test('语义定位脚本将名称作为 JSON 数据而非源码拼接',()=>{
  const script=locatorScript({kind:'element',name:`按钮 ");alert(1)//`,role:'button'});
  assert.match(script,/querySelectorAll/); assert.match(script,/alert/);
});

test('稳定 ID 重复时不跨到语义相同的其他元素',()=>{
  assert.equal(stableIdMatchStatus([{scope:'main'},{scope:'main'}]),'ambiguous');
  assert.equal(stableIdMatchStatus([{scope:'main'},{scope:'aside'}],'aside'),'matched');
  const script=locatorScript({kind:'element',stonemarkId:'stable',name:'相同名称',scope:'main'});
  assert.match(script,/if\(a\.length>1&&t\.scope\)/);
  assert.doesNotMatch(script,/if\(a\.length!==1\)a=semantic/);
});

test('元素目标矩形转换为文档坐标',()=>{
  const target=targetFromSelection({kind:'element',candidateId:'a'},[{id:'a',kind:'element',label:'按钮',rect:{x:.2,y:.25,width:.1,height:.1},stonemarkId:'stable'}],1000,800,{x:0,y:300});
  assert.deepEqual(target?.rect,{x:200,y:500,width:100,height:80});
});

test('连续标注校验仅允许 annotate/quick 启用并拒绝非布尔值', () => {
  assert.equal(shouldContinueReviewCapture('annotate', true), true);
  assert.equal(shouldContinueReviewCapture('quick', true), true);
  assert.equal(shouldContinueReviewCapture('annotate', false), false);
  assert.equal(shouldContinueReviewCapture('annotate', undefined), false);
  assert.equal(shouldContinueReviewCapture('relocate', true), false);
  assert.equal(shouldContinueReviewCapture('edit', true), false);
  assert.throws(() => shouldContinueReviewCapture('annotate', 'yes'), /保存字段无效/);
});

test('连续标注保存后保留原始干净截图并重置 reviewId/version/attachments，避免覆盖上一条或串联涂鸦', () => {
  const cleanPng = Buffer.from('clean-screenshot-bytes');
  const inkedPng = Buffer.from('inked-screenshot-bytes');
  const capturedEvidence = {
    evidenceId: '现场-initial',
    workspaceId: 'ws-1',
    revisionId: 'R1',
    pageId: 'orders.list',
    path: 'orders/list.html',
    viewport: { width: 1440, height: 900, scale: 1 },
    scroll: { x: 0, y: 120 },
    capturedAt: '2026-12-08T10:00:00.000Z',
  };
  const session: ReviewCaptureSessionState = {
    mode: 'annotate',
    reviewId: undefined,
    evidence: { ...capturedEvidence },
    capturedEvidence,
    image: cleanPng,
    attachments: new Map([['附件-1', { fileName: 'log.txt', bytes: Buffer.from('abc') }]]),
    existingAttachments: new Map(),
    expectedVersion: null,
    draft: undefined,
  };
  const firstSaved = {
    reviewId: '问题-1',
    evidence: { ...capturedEvidence, evidenceId: '证据-inked-1', screenshot: '证据-inked-1' },
    fields: { expected: '第一条问题', actual: '', severity: 'normal' as const, reproduction: '' },
    attachments: [{ evidenceId: '附件-1', fileName: 'log.txt', sizeBytes: 3 }],
    version: 1,
    createdAt: '2026-12-08T10:00:01.000Z',
    updatedAt: '2026-12-08T10:00:01.000Z',
  };

  advanceReviewCaptureAfterSave(session, firstSaved, inkedPng, true, () => '现场-next-2');

  assert.equal(session.image, cleanPng, '必须保留未涂鸦的原始截图');
  assert.equal(session.reviewId, undefined, '下一次保存必须生成新 reviewId');
  assert.equal(session.expectedVersion, null, '新草稿的 expectedVersion 必须为 null');
  assert.equal(session.draft, undefined);
  assert.equal(session.evidence.evidenceId, '现场-next-2');
  assert.equal(session.evidence.screenshot, undefined);
  assert.equal(session.evidence.pageId, 'orders.list');
  assert.deepEqual(session.evidence.scroll, { x: 0, y: 120 });
  assert.equal(session.attachments.size, 0);
  assert.equal(session.existingAttachments.size, 0);

  // Simulate saving a second issue on the same frozen capture (no brush ink).
  const secondSaved = {
    reviewId: '问题-2',
    evidence: { ...session.evidence, screenshot: session.evidence.evidenceId },
    fields: { expected: '第二条问题', actual: '', severity: 'high' as const, reproduction: '' },
    attachments: [],
    version: 1,
    createdAt: '2026-12-08T10:00:05.000Z',
    updatedAt: '2026-12-08T10:00:05.000Z',
  };
  advanceReviewCaptureAfterSave(session, secondSaved, session.image, true, () => '现场-next-3');
  assert.notEqual(firstSaved.reviewId, secondSaved.reviewId);
  assert.notEqual(firstSaved.evidence.evidenceId, secondSaved.evidence.evidenceId);
  assert.equal(session.image, cleanPng);
  assert.equal(session.evidence.evidenceId, '现场-next-3');
});

test('非连续模式或 relocate 模式保持既有保存后会话更新行为', () => {
  const cleanPng = Buffer.from('clean-screenshot-bytes');
  const inkedPng = Buffer.from('inked-screenshot-bytes');
  const capturedEvidence = {
    evidenceId: '现场-legacy',
    workspaceId: 'ws-1',
    revisionId: 'R1',
    pageId: 'orders.list',
    path: 'orders/list.html',
    viewport: { width: 1440, height: 900, scale: 1 },
    scroll: { x: 0, y: 0 },
    capturedAt: '2026-12-08T10:00:00.000Z',
  };
  const session: ReviewCaptureSessionState = {
    mode: 'annotate',
    evidence: { ...capturedEvidence },
    capturedEvidence,
    image: cleanPng,
    attachments: new Map(),
    existingAttachments: new Map(),
    expectedVersion: null,
  };
  const saved = {
    reviewId: '问题-legacy',
    evidence: { ...capturedEvidence, evidenceId: '证据-legacy', screenshot: '证据-legacy' },
    fields: { expected: '传统保存', actual: '', severity: 'normal' as const, reproduction: '' },
    attachments: [{ evidenceId: '附件-9', fileName: 'note.txt', sizeBytes: 12 }],
    version: 2,
    createdAt: '2026-12-08T10:00:01.000Z',
    updatedAt: '2026-12-08T10:00:01.000Z',
  };

  advanceReviewCaptureAfterSave(session, saved, inkedPng, false);
  assert.equal(session.reviewId, '问题-legacy');
  assert.equal(session.expectedVersion, 2);
  assert.equal(session.image, inkedPng);
  assert.equal(session.draft, saved);
  assert.deepEqual(session.existingAttachments.get('附件-9'), { fileName: 'note.txt', sizeBytes: 12 });
});
