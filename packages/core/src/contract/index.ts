import type { components, operations, paths } from './openapi.g.js';
import type {
  Alert,
  AlertCondition,
  AlertDecision,
  AlertList,
  ApiKey,
  ApiKeyCreate,
  ApiKeyList,
  ApiTokenScope,
  CreateAlertRequest,
  CreateApiKeyRequest,
  CreateIncidentNoteRequest,
  CreateIncidentRequest,
  CreateMonitorRequest,
  CreateProjectRequest,
  Event,
  EventList,
  ExportCreated,
  ExportStatus,
  Incident,
  IncidentList,
  Issue,
  IssueList,
  LlmCall,
  LlmCallFacet,
  LlmCallList,
  Log,
  LogList,
  Metric,
  MetricList,
  Monitor,
  MonitorCreate,
  MonitorList,
  OnCallWhoIsOnCall,
  OpenApiDocument,
  Organization,
  Problem,
  ProblemError,
  Project,
  ProjectList,
  QueryExplainResult,
  QueryFieldsResponse,
  QueryRunResult,
  QuerySpec,
  QuerySqlRequest,
  Report,
  ReportRunPage,
  ReportsList,
  ReportSpec,
  Trace,
  TraceList,
  UpdateAlertRequest,
  UpdateApiKeyRequest,
  UpdateMonitorRequest,
  UpdateProjectRequest,
} from './openapi.g.js';

export type { components, operations, paths };

export type {
  Alert,
  AlertCondition,
  AlertDecision,
  AlertList,
  ApiKey,
  ApiKeyCreate,
  ApiKeyList,
  ApiTokenScope,
  CreateAlertRequest,
  CreateApiKeyRequest,
  CreateIncidentNoteRequest,
  CreateIncidentRequest,
  CreateMonitorRequest,
  CreateProjectRequest,
  Event,
  EventList,
  ExportCreated,
  ExportStatus,
  Incident,
  IncidentList,
  Issue,
  IssueList,
  LlmCall,
  LlmCallFacet,
  LlmCallList,
  Log,
  LogList,
  Metric,
  MetricList,
  Monitor,
  MonitorCreate,
  MonitorList,
  OnCallWhoIsOnCall,
  OpenApiDocument,
  Organization,
  Problem,
  ProblemError,
  Project,
  ProjectList,
  QueryExplainResult,
  QueryFieldsResponse,
  QueryRunResult,
  QuerySpec,
  QuerySqlRequest,
  Report,
  ReportRunPage,
  ReportsList,
  ReportSpec,
  Trace,
  TraceList,
  UpdateAlertRequest,
  UpdateApiKeyRequest,
  UpdateMonitorRequest,
  UpdateProjectRequest,
};

export type OperationId = keyof operations;

export type ProblemDetails = Problem;

type SuccessStatusCode = 200 | 201 | 202 | 203 | 204 | 205 | 206 | 207 | 208 | 226;

type Pick2xxResponses<T> = Pick<T, Extract<keyof T, SuccessStatusCode>>;

type ResponseSuccessBody<R> = R extends { content?: never }
  ? undefined
  : R extends { content: infer C }
    ? C extends { 'application/json': infer B }
      ? B
      : C extends { 'application/x-ndjson': infer B }
        ? B
        : C[keyof C]
    : never;

export type SuccessResponse<Op extends OperationId> = {
  [S in keyof Pick2xxResponses<operations[Op]['responses']>]: ResponseSuccessBody<
    Pick2xxResponses<operations[Op]['responses']>[S]
  >;
}[keyof Pick2xxResponses<operations[Op]['responses']>];

export type RequestBody<Op extends OperationId> = operations[Op] extends {
  requestBody: infer RB;
}
  ? RB extends { content: { 'application/json': infer B } }
    ? B
    : RB extends { content: infer C }
      ? C[keyof C]
      : never
  : never;

export type QueryParams<Op extends OperationId> = NonNullable<
  operations[Op]['parameters']['query']
>;

export type PathParams<Op extends OperationId> = NonNullable<
  operations[Op]['parameters']['path']
>;