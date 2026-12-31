import { requestWorkspaceTransport, workspaceEndpoint } from './transport.js';
import { contract } from '../contracts/index.js';
import type { ReviewBatch, BatchAttempt } from '../contracts/index.js';
import type { WorkspaceContext } from '../contracts/workspace-service.js';
import type { WorkspaceDiagnostics, WorkspaceServiceStatus } from '../contracts/workspace-service.js';
import type { SaveWorkspaceSettingsInput, WorkspaceSettings } from '../contracts/workspace-settings.js';
import { readManagementKey } from './management-key.js';
import type { ProjectInspection, ProjectImportInput, ProjectIndex, ProjectRegisterInput, RegisteredWorkspace, ProjectTemplate, ProjectTemplateInput, ProjectTemplateInitializeInput } from '../contracts/project-index.js';
import type { DemoBaseline } from '../contracts/index.js';
import type { RevisionChanges, RevisionHistory, RevisionInfo, RevisionPreview } from '../contracts/revisions.js';
import type { DeleteReviewDraftsResult, ReviewDraft, ReviewDraftPage, ReviewDraftPayload } from '../contracts/review-drafts.js';
import type { ArchivePassedIssuesResult, ReviewStatus, ReviewIssuePage, ReviewIssueDetail, FeedbackBatch, FeedbackBatchPage, CreateFeedbackBatchInput, ReviewSubmit } from '../contracts/review-feedback.js';
import type { RecordedFlow, RecordedFlowPage, RecordedFlowPayload } from '../contracts/recorded-flows.js';
import type { ReplayRun, ReplayRunPage, ReplayRunPayload } from '../contracts/replay-runs.js';
import type { PublishedReviewListOptions, PublishedReviewPage, PublishedBatchPage, PublishedBatch, PublishedReviewDetail, PublishedEvidence, PublishedFlow } from '../contracts/review-handoff.js';
import type { AIHostConfiguration, AIHostConfigurationPayload, AIHostRun, AIHostRunCreateInput, AIHostRunUpdateInput, AIHostRunConfirmExitInput, AIHostRunPage, FeedbackHost } from '../contracts/ai-hosts.js';
import type { ReviewVerificationContext } from '../contracts/review-verification.js';
import type { ExportWorkspacePackageInput, ExportWorkspacePackageResult, InspectWorkspacePackageInput, InspectWorkspacePackageResult, ImportWorkspacePackageInput, ImportWorkspacePackageResult, MaterializeRevisionForExportInput, MaterializeRevisionForExportResult, MaterializationStatus, MaterializationAckInput } from '../contracts/workspace-transfer.js';
import type { GlobalOverview, GlobalOverviewRangeInput } from '../contracts/global-overview.js';

const endpoint = workspaceEndpoint();
export async function listReviewDrafts(workspaceId:string,offset=0):Promise<ReviewDraftPage>{return await requestWorkspaceTransport(endpoint,{method:'review_draft_list',workspaceId,offset}) as ReviewDraftPage;}
export async function getReviewDraft(workspaceId:string,reviewId:string):Promise<ReviewDraft>{return await requestWorkspaceTransport(endpoint,{method:'review_draft_get',workspaceId,reviewId}) as ReviewDraft;}
export async function saveReviewDraft(workspaceId:string,draft:ReviewDraftPayload,expectedVersion:number|null):Promise<ReviewDraft>{return await requestWorkspaceTransport(endpoint,{method:'review_draft_save',workspaceId,draft,expectedVersion}) as ReviewDraft;}
export async function deleteReviewDrafts(workspaceId:string,reviewIds:string[]):Promise<DeleteReviewDraftsResult>{return await management('review_draft_delete',{workspaceId,reviewIds}) as DeleteReviewDraftsResult;}
export async function listReviewIssues(workspaceId:string,status:ReviewStatus|null=null,offset=0,includeArchived=false):Promise<ReviewIssuePage>{return await management('review_issue_list',{workspaceId,status,offset,...(includeArchived?{includeArchived:true}:{})}) as ReviewIssuePage;}
export async function getReviewIssue(workspaceId:string,reviewId:string):Promise<ReviewIssueDetail>{return await management('review_issue_get',{workspaceId,reviewId}) as ReviewIssueDetail;}
export async function archivePassedIssues(workspaceId:string,reviewIds:string[]):Promise<ArchivePassedIssuesResult>{return await management('review_issue_archive_passed',{workspaceId,reviewIds}) as ArchivePassedIssuesResult;}
export async function getReviewVerification(workspaceId:string,reviewId:string,batchId?:string):Promise<ReviewVerificationContext>{return await management('review_verification_get',{workspaceId,reviewId,...(batchId?{batchId}:{})}) as ReviewVerificationContext;}
export async function exportWorkspacePackage(workspaceId:string,input:ExportWorkspacePackageInput):Promise<ExportWorkspacePackageResult>{return await management('workspace_transfer_export',{workspaceId,input},30*60_000) as ExportWorkspacePackageResult;}
export async function inspectWorkspacePackage(input:InspectWorkspacePackageInput):Promise<InspectWorkspacePackageResult>{return await management('workspace_transfer_inspect',{input},30*60_000) as InspectWorkspacePackageResult;}
export async function importWorkspacePackage(input:ImportWorkspacePackageInput):Promise<ImportWorkspacePackageResult>{return await management('workspace_transfer_import',{input},30*60_000) as ImportWorkspacePackageResult;}
export async function materializeRevisionForExport(workspaceId:string,input:MaterializeRevisionForExportInput):Promise<MaterializeRevisionForExportResult>{return await management('workspace_transfer_materialize',{workspaceId,input},30*60_000) as MaterializeRevisionForExportResult;}
export async function getMaterializationStatus(workspaceId:string,operationId:string):Promise<MaterializationStatus>{return await management('workspace_materialization_status',{workspaceId,operationId}) as MaterializationStatus;}
export async function ackMaterializationCleanup(workspaceId:string,input:MaterializationAckInput):Promise<void>{await management('workspace_materialization_ack',{workspaceId,input});}
export async function listFeedbackBatches(workspaceId:string,offset=0,includeArchived=false):Promise<FeedbackBatchPage>{return await management('feedback_batch_list',{workspaceId,offset,...(includeArchived?{includeArchived:true}:{})}) as FeedbackBatchPage;}
export async function getFeedbackBatch(workspaceId:string,batchId:string):Promise<FeedbackBatch>{return await management('feedback_batch_get',{workspaceId,batchId}) as FeedbackBatch;}
export async function createFeedbackBatch(workspaceId:string,input:CreateFeedbackBatchInput){return await management('feedback_batch_create',{workspaceId,input});}
export async function resumeFeedbackBatch(workspaceId:string,batchId:string){return await management('feedback_batch_resume',{workspaceId,batchId});}
export async function addFeedbackComment(workspaceId:string,reviewId:string,text:string){return await management('feedback_comment_add',{workspaceId,reviewId,text});}
export async function resolveFeedbackRevision(workspaceId:string,reviewId:string,revisionId:string|null,reason:string,expectedBatchId?:string|null){return await management('feedback_revision_resolve',{workspaceId,reviewId,revisionId,reason,...(expectedBatchId!==undefined?{expectedBatchId}:{})});}
export async function decideFeedbackIssue(workspaceId:string,reviewId:string,revisionId:string,decision:'pass'|'return',reason:string,expectedBatchId?:string|null){return await management('feedback_issue_decide',{workspaceId,reviewId,revisionId,decision,reason,...(expectedBatchId!==undefined?{expectedBatchId}:{})});}
export async function returnUnfinishedFeedbackIssue(workspaceId:string,reviewId:string,reason:string,expectedBatchId?:string|null){return await management('feedback_issue_return_unfinished',{workspaceId,reviewId,reason,...(expectedBatchId!==undefined?{expectedBatchId}:{})});}
export async function finishFeedbackAttempt(workspaceId:string,batchId:string,attemptId:string){return await management('feedback_attempt_finish',{workspaceId,batchId,attemptId});}
export async function claimFeedbackBatch(workspaceId:string,batchId:string,requestId:string){return await requestWorkspaceTransport(endpoint,{method:'review_claim_batch',workspaceId,batchId,requestId});}
export async function submitFeedbackFix(workspaceId:string,input:ReviewSubmit){return await requestWorkspaceTransport(endpoint,{method:'review_submit_fix',workspaceId,input});}
export async function listRecordedFlows(workspaceId:string,offset=0):Promise<RecordedFlowPage>{return await requestWorkspaceTransport(endpoint,{method:'recorded_flow_list',workspaceId,offset}) as RecordedFlowPage;}
export async function getRecordedFlow(workspaceId:string,flowId:string):Promise<RecordedFlow>{return await requestWorkspaceTransport(endpoint,{method:'recorded_flow_get',workspaceId,flowId}) as RecordedFlow;}
export async function saveRecordedFlow(workspaceId:string,flow:RecordedFlowPayload,expectedVersion:number|null):Promise<RecordedFlow>{return await management('recorded_flow_save',{workspaceId,flow,expectedVersion}) as RecordedFlow;}
export async function listReplayRuns(workspaceId:string,flowId:string|null,offset=0):Promise<ReplayRunPage>{return await management('replay_run_list',{workspaceId,flowId,offset}) as ReplayRunPage;}
export async function getReplayRun(workspaceId:string,runId:string):Promise<ReplayRun>{return await management('replay_run_get',{workspaceId,runId}) as ReplayRun;}
export async function saveReplayRun(workspaceId:string,payload:ReplayRunPayload,expectedVersion:number|null):Promise<ReplayRun>{return await management('replay_run_save',{workspaceId,payload,expectedVersion}) as ReplayRun;}
export async function listPublishedReviews(workspaceId:string,options:PublishedReviewListOptions={}):Promise<PublishedReviewPage>{return await requestWorkspaceTransport(endpoint,{method:'published_review_list',workspaceId,...options}) as PublishedReviewPage;}
export async function listPublishedBatches(workspaceId:string,offset=0):Promise<PublishedBatchPage>{return await requestWorkspaceTransport(endpoint,{method:'published_batch_list',workspaceId,offset}) as PublishedBatchPage;}
export async function getPublishedBatch(workspaceId:string,batchId:string):Promise<PublishedBatch>{return await requestWorkspaceTransport(endpoint,{method:'published_batch_get',workspaceId,batchId}) as PublishedBatch;}
export async function getPublishedReview(workspaceId:string,batchId:string,reviewId:string):Promise<PublishedReviewDetail>{return await requestWorkspaceTransport(endpoint,{method:'published_review_get',workspaceId,batchId,reviewId}) as PublishedReviewDetail;}
export async function getPublishedEvidence(workspaceId:string,batchId:string,evidenceId:string):Promise<PublishedEvidence>{return await requestWorkspaceTransport(endpoint,{method:'published_evidence_get',workspaceId,batchId,evidenceId}) as PublishedEvidence;}
export async function getPublishedFlow(workspaceId:string,batchId:string,flowId:string):Promise<PublishedFlow>{return await requestWorkspaceTransport(endpoint,{method:'published_flow_get',workspaceId,batchId,flowId}) as PublishedFlow;}
export async function getAIHostConfiguration(
  workspaceId: string,
  host: FeedbackHost,
): Promise<AIHostConfiguration | null> {
  return await management('ai_host_configuration_get', { workspaceId, host }) as AIHostConfiguration | null;
}

export async function saveAIHostConfiguration(
  workspaceId: string,
  configuration: AIHostConfigurationPayload,
  expectedVersion: number | null,
): Promise<AIHostConfiguration> {
  return await management('ai_host_configuration_save', {
    workspaceId,
    configuration,
    expectedVersion,
  }) as AIHostConfiguration;
}

export async function listAIHostRuns(
  workspaceId: string,
  offset = 0,
  batchId?: string,
): Promise<AIHostRunPage> {
  return await management('ai_host_run_list', {
    workspaceId,
    offset,
    ...(batchId ? { batchId } : {}),
  }) as AIHostRunPage;
}

export async function getAIHostRun(workspaceId: string, runId: string): Promise<AIHostRun> {
  return await management('ai_host_run_get', { workspaceId, runId }) as AIHostRun;
}

export async function createAIHostRun(
  workspaceId: string,
  input: AIHostRunCreateInput,
): Promise<{ run: AIHostRun; created: boolean }> {
  return await management('ai_host_run_create', { workspaceId, input }) as {
    run: AIHostRun;
    created: boolean;
  };
}

export async function updateAIHostRun(
  workspaceId: string,
  input: AIHostRunUpdateInput,
): Promise<AIHostRun> {
  return await management('ai_host_run_update', { workspaceId, input }) as AIHostRun;
}

export async function confirmAIHostRunExit(
  workspaceId: string,
  input: AIHostRunConfirmExitInput,
): Promise<AIHostRun> {
  return await management('ai_host_run_confirm_exit', { workspaceId, input }) as AIHostRun;
}
async function management(method:string,fields:Record<string,unknown>={},timeoutMs=3000) {let key:string; try {key=await readManagementKey(endpoint);} catch(e) {throw new Error(`无法读取本地控制凭据：${(e as Error).message}`);} return requestWorkspaceTransport(endpoint,{method,...fields,controlKey:key},timeoutMs);}
export type { WorkspaceContext };
export async function requestServiceStatus():Promise<WorkspaceServiceStatus>{return await requestWorkspaceTransport(endpoint,{method:'service_get_status'}) as WorkspaceServiceStatus;}
export async function getWorkspaceSettings(workspaceId:string):Promise<WorkspaceSettings>{return await management('workspace_settings_get',{workspaceId}) as WorkspaceSettings;}
export async function saveWorkspaceSettings(workspaceId:string,input:SaveWorkspaceSettingsInput):Promise<WorkspaceSettings>{return await management('workspace_settings_save',{workspaceId,input}) as WorkspaceSettings;}
export async function getWorkspaceDiagnostics(workspaceId:string):Promise<WorkspaceDiagnostics>{return await management('workspace_get_diagnostics',{workspaceId}) as WorkspaceDiagnostics;}
export async function getGlobalOverview(
  options?: GlobalOverviewRangeInput | number,
  timeoutMs = 5_000,
): Promise<GlobalOverview> {
  const effectiveTimeout = typeof options === 'number' ? options : timeoutMs;
  const fields: Record<string, unknown> = {};
  if (options && typeof options === 'object') {
    if (options.days !== undefined) fields.days = options.days;
    if (options.startDate !== undefined) fields.startDate = options.startDate;
    if (options.endDate !== undefined) fields.endDate = options.endDate;
  }
  return await management('/v1/global-overview', fields, effectiveTimeout) as GlobalOverview;
}
export async function requestWorkspaceContext(workspaceId = process.env.STONEMARK_WORKSPACE_ID): Promise<WorkspaceContext> { return await requestWorkspaceTransport(endpoint, { method:'project_get_context', workspaceId }) as WorkspaceContext; }
export async function requestWorkspaceContract() { const result = await requestWorkspaceTransport(endpoint, { method:'project_get_contract' }) as { contract: typeof contract }; return result.contract; }
export async function saveWorkspaceEvidenceObject(workspaceId:string,evidenceId:string,bytes:Uint8Array) { if(bytes.byteLength>8*1024*1024) throw new Error('证据对象超过 8 MiB'); return await requestWorkspaceTransport(endpoint,{method:'evidence_save_object',workspaceId,evidenceId,base64:Buffer.from(bytes).toString('base64')}); }
export async function getWorkspaceEvidenceObject(workspaceId:string,evidenceId:string):Promise<Uint8Array> { const value=await requestWorkspaceTransport(endpoint,{method:'evidence_get_object',workspaceId,evidenceId}) as {base64:string}; return Buffer.from(value.base64,'base64'); }
export async function saveWorkspaceBatch(workspaceId:string,batch:ReviewBatch) { return requestWorkspaceTransport(endpoint,{method:'batch_save',workspaceId,batch}); }
export async function claimWorkspaceBatch(workspaceId:string,batchId:string,requestId:string):Promise<BatchAttempt> { return await requestWorkspaceTransport(endpoint,{method:'batch_claim',workspaceId,batchId,requestId}) as BatchAttempt; }
export async function finishWorkspaceAttempt(workspaceId:string,batchId:string,attemptId:string) { return requestWorkspaceTransport(endpoint,{method:'attempt_finish',workspaceId,batchId,attemptId}); }
export async function inspectProjectDirectory(directory:string):Promise<ProjectInspection> {return await management('project_inspect_directory',{directory}) as ProjectInspection;}
export async function openProjectDirectory(selectionToken:string):Promise<WorkspaceContext> {return await management('project_open_directory',{selectionToken}) as WorkspaceContext;}
export async function initializeProjectDirectory(selectionToken:string,input:ProjectImportInput):Promise<WorkspaceContext> {return await management('project_initialize_directory',{selectionToken,input}) as WorkspaceContext;}
export async function listProjectWorkspaces():Promise<RegisteredWorkspace[]> {return await management('project_list_workspaces') as RegisteredWorkspace[];}
export async function listProjectTrash():Promise<RegisteredWorkspace[]> {return await management('project_list_trash') as RegisteredWorkspace[];}
export async function listArchivedProjectWorkspaces():Promise<RegisteredWorkspace[]> {return await management('project_list_archived') as RegisteredWorkspace[];}
export async function archiveProjectWorkspace(workspaceId:string):Promise<RegisteredWorkspace> {return await management('project_archive_workspace',{workspaceId}) as RegisteredWorkspace;}
export async function unarchiveProjectWorkspace(workspaceId:string):Promise<RegisteredWorkspace> {return await management('project_unarchive_workspace',{workspaceId}) as RegisteredWorkspace;}
export async function deleteProjectWorkspace(workspaceId:string):Promise<RegisteredWorkspace> {return await management('project_delete_workspace',{workspaceId}) as RegisteredWorkspace;}
export async function restoreProjectWorkspace(workspaceId:string):Promise<RegisteredWorkspace> {return await management('project_restore_workspace',{workspaceId}) as RegisteredWorkspace;}
export async function purgeProjectWorkspace(workspaceId:string):Promise<void> {await management('project_purge_workspace',{workspaceId});}
export async function saveProjectTemplate(input:ProjectTemplateInput):Promise<ProjectTemplate> {return await management('project_template_save',{input}) as ProjectTemplate;}
export async function listProjectTemplates():Promise<ProjectTemplate[]> {return await management('project_template_list') as ProjectTemplate[];}
export async function initializeProjectTemplate(input:ProjectTemplateInitializeInput):Promise<WorkspaceContext> {return await management('project_template_initialize',{input}) as WorkspaceContext;}
export async function requestProjectIndex(workspaceId:string):Promise<ProjectIndex> {return await requestWorkspaceTransport(endpoint,{method:'project_get_index',workspaceId}) as ProjectIndex;}
export async function registerProjectPage(workspaceId:string,input:ProjectRegisterInput):Promise<ProjectIndex> {return await management('project_register_page',{workspaceId,input}) as ProjectIndex;}
export async function relocateProjectWorkspace(workspaceId:string,selectionToken:string):Promise<WorkspaceContext> {return await management('project_relocate_workspace',{workspaceId,selectionToken}) as WorkspaceContext;}
export async function requestRevisionHistory(workspaceId:string,offset=0):Promise<RevisionHistory>{return await requestWorkspaceTransport(endpoint,{method:'revision_list',workspaceId,offset}) as RevisionHistory;}
export async function requestRevisionInfo(workspaceId:string,revisionId:string):Promise<RevisionInfo>{return await requestWorkspaceTransport(endpoint,{method:'revision_get',workspaceId,revisionId}) as RevisionInfo;}
export async function requestRevisionChanges(workspaceId:string,revisionId:string,fromRevisionId?:string|null,offset=0):Promise<RevisionChanges>{return await requestWorkspaceTransport(endpoint,{method:'revision_changes',workspaceId,revisionId,...(fromRevisionId===undefined?{}:{fromRevisionId}),offset}) as RevisionChanges;}
export async function requestRevisionRefresh(workspaceId:string):Promise<void>{await requestWorkspaceTransport(endpoint,{method:'revision_refresh',workspaceId});}
export async function openRevisionPreview(workspaceId:string,revisionId:string,scenarioId?:string|null,pageId?:string,pagePath?:string):Promise<RevisionPreview>{return await requestWorkspaceTransport(endpoint,{method:'revision_open_preview',workspaceId,revisionId,...(scenarioId===undefined?{}:{scenarioId}),...(pageId?{pageId}:{}),...(pagePath?{pagePath}:{})}) as RevisionPreview;}
export async function closeRevisionPreview(workspaceId:string,sessionId:string):Promise<void>{await requestWorkspaceTransport(endpoint,{method:'revision_close_preview',workspaceId,sessionId});}
export async function setRevisionBaseline(baseline:DemoBaseline):Promise<DemoBaseline>{return await management('revision_set_baseline',{workspaceId:baseline.workspaceId,revisionId:baseline.revisionId,entryPageId:baseline.entryPageId,scenarioId:baseline.scenarioId}) as DemoBaseline;}
