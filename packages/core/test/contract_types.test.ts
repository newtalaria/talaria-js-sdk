import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  CreateProjectRequest,
  IncidentList,
  ProblemDetails,
  Project,
  RequestBody,
  SuccessResponse,
} from '../src/contract/index.ts';

type Equal<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type AssertListIncidents = Expect<Equal<SuccessResponse<'listIncidents'>, IncidentList>>;
type AssertCreateProjectBody = Expect<Equal<RequestBody<'createProject'>, CreateProjectRequest>>;
type AssertCreateProjectResponse = Expect<Equal<SuccessResponse<'createProject'>, Project>>;
type AssertAddIncidentNote204 = Expect<Equal<SuccessResponse<'addIncidentNote'>, undefined>>;
type AssertDownloadExport = Expect<Equal<SuccessResponse<'downloadExport'>, string>>;
type AssertProblemRequired = Expect<
  Equal<Pick<ProblemDetails, 'code' | 'status' | 'requestId'>, { code: string; status: number; requestId: string }>
>;
type AssertProblemDetailsExtendsRequired = Expect<
  ProblemDetails extends { code: string; status: number; requestId: string } ? true : false
>;

// Compile-time assertions (referenced so tsc counts them as used under strict checking).
const _contractTypeChecks: [
  AssertListIncidents,
  AssertCreateProjectBody,
  AssertCreateProjectResponse,
  AssertAddIncidentNote204,
  AssertDownloadExport,
  AssertProblemRequired,
  AssertProblemDetailsExtendsRequired,
] = [true, true, true, true, true, true, true];

void _contractTypeChecks;

const here = dirname(fileURLToPath(import.meta.url));
const coreRoot = join(here, basename(here) === 'dist' ? '../..' : '..');
const repoRoot = join(coreRoot, '../..');

describe('contract pin', () => {
  it('vendored openapi sha256 matches contract/SOURCE.json', () => {
    const specPath = join(repoRoot, 'contract/v1.yaml');
    const source = JSON.parse(readFileSync(join(repoRoot, 'contract/SOURCE.json'), 'utf8')) as {
      sha256: string;
    };
    const digest = createHash('sha256').update(readFileSync(specPath)).digest('hex');
    assert.equal(digest, source.sha256);
  });
});