import { McpServer } from '@modelcontextprotocol/server';
import { applicationVersion } from '../shared/app-version.js';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { idSchema, reviewSubmitSchema } from '../contracts/index.js';
import { reviewStatusSchema } from '../contracts/review-feedback.js';
import { publishedReviewListOptionsSchema } from '../contracts/review-handoff.js';
import {
  claimFeedbackBatch,
  finishWorkspaceAttempt,
  getPublishedBatch,
  getPublishedEvidence,
  getPublishedFlow,
  getPublishedReview,
  listPublishedBatches,
  listPublishedReviews,
  requestWorkspaceContext,
  requestWorkspaceContract,
  submitFeedbackFix,
} from '../workspace-service/client.js';

const contextSchema = z.object({ workspaceId: idSchema.optional() }).strict();
const workspaceSchema = z.object({ workspaceId: idSchema }).strict();
const listSchema = workspaceSchema.extend({
  kind: z.enum(['issues', 'batches']).default('issues'),
  batchId: idSchema.optional(),
  status: reviewStatusSchema.exclude(['draft']).optional(),
  offset: z.number().int().nonnegative().default(0),
}).strict();
const batchSchema = workspaceSchema.extend({ batchId: idSchema }).strict();
const reviewSchema = batchSchema.extend({ reviewId: idSchema, historyOffset: z.number().int().nonnegative().default(0) }).strict();
const evidenceSchema = batchSchema.extend({ evidenceId: idSchema }).strict();
const flowSchema = batchSchema.extend({ flowId: idSchema, stepOffset: z.number().int().nonnegative().default(0), stepLimit: z.number().int().min(1).max(100).default(50) }).strict();
const claimSchema = batchSchema.extend({ requestId: idSchema }).strict();
const finishSchema = batchSchema.extend({ attemptId: idSchema }).strict();

function errorResult(error: unknown) {
  if (error instanceof z.ZodError) {
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ code: 'INVALID_ARGUMENT', message: '工具参数无效，请检查字段类型、取值和长度' }) }] };
  }
  const value = error as NodeJS.ErrnoException;
  return {
    isError: true,
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        code: value.code ?? 'SERVICE_ERROR',
        message: error instanceof Error ? error.message : '工作区服务错误',
      }),
    }],
  };
}

function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

export function createServer() {
  const boundWorkspaceId = process.env.STONEMARK_WORKSPACE_ID?.trim() || undefined;
  if (process.env.STONEMARK_WORKSPACE_ID !== undefined && !boundWorkspaceId) {
    delete process.env.STONEMARK_WORKSPACE_ID;
  }
  const server = new McpServer({ name: 'stonemark-workspace', version: applicationVersion() });
  const workspaceFor = (workspaceId: string) => {
    if (boundWorkspaceId && boundWorkspaceId !== workspaceId) {
      throw Object.assign(
        new Error(
          `请求工作区（${workspaceId}）与当前 MCP 进程绑定的工作区（${boundWorkspaceId}）不一致。请在 StoneMark 设置中重新同步或更新 MCP 配置，或在全局共享配置中移除固定的 STONEMARK_WORKSPACE_ID。`,
        ),
        { code: 'WORKSPACE_MISMATCH' },
      );
    }
    return workspaceId;
  };

  server.registerTool('project_get_contract', {
    description: '读取石标项目约定与共享契约。',
    inputSchema: { formatVersion: z.number().int().optional() },
  }, async ({ formatVersion }) => {
    try {
      if (formatVersion !== undefined && formatVersion !== 1) throw Object.assign(new Error(`不支持契约格式版本：${formatVersion}`), { code: 'UNSUPPORTED_CONTRACT_VERSION' });
      return textResult(await requestWorkspaceContract());
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('project_get_context', {
    description: '读取指定或当前绑定工作区的项目、页面与修订上下文。',
    inputSchema: { workspaceId: idSchema.optional() },
  }, async (input) => {
    try {
      const parsed = contextSchema.parse(input);
      const requested = parsed.workspaceId ?? boundWorkspaceId;
      return textResult(await requestWorkspaceContext(requested ? workspaceFor(requested) : undefined));
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('review_list', {
    description: '分页读取已发布的问题摘要或反馈批次。',
    inputSchema: {
      workspaceId: idSchema, kind: z.enum(['issues', 'batches']).optional(), batchId: idSchema.optional(), status: reviewStatusSchema.exclude(['draft']).optional(), offset: z.number().int().nonnegative().optional(),
    },
  }, async (input) => {
    try {
      const parsed = listSchema.parse(input);
      const owner = workspaceFor(parsed.workspaceId);
      if (parsed.kind === 'batches') return textResult(await listPublishedBatches(owner, parsed.offset));
      const options = publishedReviewListOptionsSchema.parse({ batchId: parsed.batchId, status: parsed.status, offset: parsed.offset });
      return textResult(await listPublishedReviews(owner, options));
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('review_claim_batch', {
    description: '领取指定的已发布反馈批次。',
    inputSchema: { workspaceId: idSchema, batchId: idSchema, requestId: idSchema },
  }, async (input) => {
    try {
      const parsed = claimSchema.parse(input);
      const owner = workspaceFor(parsed.workspaceId);
      const batch = await getPublishedBatch(owner, parsed.batchId);
      if (batch.workspaceId !== owner || batch.batchId !== parsed.batchId) throw new Error('反馈批次不属于指定工作区');
      return textResult(await claimFeedbackBatch(owner, parsed.batchId, parsed.requestId));
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('review_get', {
    description: '读取已发布的问题快照、定位状态、修订身份与分页历史。',
    inputSchema: { workspaceId: idSchema, batchId: idSchema, reviewId: idSchema, historyOffset: z.number().int().nonnegative().optional() },
  }, async (input) => {
    try {
      const parsed = reviewSchema.parse(input);
      const detail = await getPublishedReview(workspaceFor(parsed.workspaceId), parsed.batchId, parsed.reviewId);
      return textResult({ ...detail, history: detail.history.slice(parsed.historyOffset, parsed.historyOffset + 50), nextHistoryOffset: parsed.historyOffset + 50 < detail.history.length ? parsed.historyOffset + 50 : null });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('evidence_get', {
    description: '读取已发布批次引用的证据对象。',
    inputSchema: { workspaceId: idSchema, batchId: idSchema, evidenceId: idSchema },
  }, async (input) => {
    try {
      const parsed = evidenceSchema.parse(input);
      const evidence = await getPublishedEvidence(workspaceFor(parsed.workspaceId), parsed.batchId, parsed.evidenceId);
      const metadata = { evidenceId: evidence.evidenceId, mimeType: evidence.mimeType, fileName: evidence.fileName, sizeBytes: evidence.sizeBytes, sha256: evidence.sha256 };
      if (evidence.mimeType.startsWith('image/')) return { content: [{ type: 'text' as const, text: JSON.stringify(metadata) }, { type: 'image' as const, data: evidence.base64, mimeType: evidence.mimeType }] };
      return textResult({ ...metadata, base64: evidence.base64 });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('flow_get', {
    description: '分页读取已发布流程的固定步骤。',
    inputSchema: { workspaceId: idSchema, batchId: idSchema, flowId: idSchema, stepOffset: z.number().int().nonnegative().optional(), stepLimit: z.number().int().min(1).max(100).optional() },
  }, async (input) => {
    try {
      const parsed = flowSchema.parse(input);
      const flow = await getPublishedFlow(workspaceFor(parsed.workspaceId), parsed.batchId, parsed.flowId);
      const steps = flow.steps.slice(parsed.stepOffset, parsed.stepOffset + parsed.stepLimit);
      const nextOffset = parsed.stepOffset + steps.length < flow.steps.length ? parsed.stepOffset + steps.length : null;
      const { steps: _allSteps, ...metadata } = flow;
      return textResult({ ...metadata, steps, totalSteps: flow.steps.length, nextOffset });
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('review_submit_fix', {
    description: '提交已领取批次中问题的修复结果。',
    inputSchema: reviewSubmitSchema.shape,
  }, async (input) => {
    try {
      const parsed = reviewSubmitSchema.parse(input);
      const owner = workspaceFor(parsed.workspaceId);
      const batch = await getPublishedBatch(owner, parsed.batchId);
      if (batch.workspaceId !== owner || batch.batchId !== parsed.batchId) throw new Error('反馈批次不属于指定工作区');
      return textResult(await submitFeedbackFix(owner, parsed));
    } catch (error) { return errorResult(error); }
  });

  server.registerTool('review_finish_attempt', {
    description: '结束指定已发布批次的当前领取尝试。',
    inputSchema: { workspaceId: idSchema, batchId: idSchema, attemptId: idSchema },
  }, async (input) => {
    try {
      const parsed = finishSchema.parse(input);
      const owner = workspaceFor(parsed.workspaceId);
      const batch = await getPublishedBatch(owner, parsed.batchId);
      if (batch.workspaceId !== owner || batch.batchId !== parsed.batchId) throw new Error('领取尝试不属于指定反馈批次');
      return textResult(await finishWorkspaceAttempt(owner, parsed.batchId, parsed.attemptId));
    } catch (error) { return errorResult(error); }
  });

  return server;
}

function isDirectEntry(): boolean {
  if (!process.argv[1]) return false;
  let resolved: string;
  try { resolved = realpathSync(process.argv[1]); }
  catch { resolved = path.resolve(process.argv[1]); }
  return import.meta.url === pathToFileURL(resolved).href;
}

if (isDirectEntry()) {
  serveStdio(createServer);
}
