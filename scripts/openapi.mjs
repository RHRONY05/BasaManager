// Generates docs/reference/openapi.json from the shared Zod schemas (packages/shared), so the API
// reference can't drift from the contract. Owner: architect (04-API.md).
//
//   node scripts/openapi.mjs           write the file
//   node scripts/openapi.mjs --check   exit 1 if the committed file is out of date (CI)
//
// Node 22 runs the shared .ts sources directly (type stripping). The shared package uses extensionless
// relative imports (bundler style), so a small resolve hook retries them with `.ts`.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import * as prettier from 'prettier';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      const relative = specifier.startsWith('./') || specifier.startsWith('../');
      const hasExtension = /\.[cm]?[jt]s$/.test(specifier);
      if (err?.code === 'ERR_MODULE_NOT_FOUND' && relative && !hasExtension) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = resolve(root, 'docs/reference/openapi.json');

const shared = await import('../packages/shared/src/index.ts');
const {
  errorBodySchema,
  healthResponseSchema,
  readyResponseSchema,
  publicConfigResponseSchema,
  orgDetailResponseSchema,
  updateOrgRequestSchema,
  orgMembersResponseSchema,
  updateCaretakerBuildingsRequestSchema,
  inviteCaretakerRequestSchema,
  orgInvitesResponseSchema,
  createBuildingRequestSchema,
  updateBuildingRequestSchema,
  buildingResponseSchema,
  buildingsListResponseSchema,
  createUnitRequestSchema,
  updateUnitRequestSchema,
  unitResponseSchema,
  unitsListResponseSchema,
  createLeaseSchema,
  getActiveLeaseQuerySchema,
  recordDepositSchema,
  singleLeaseResponseSchema,
  leasesListResponseSchema,
  depositEntryResponseSchema,
  giveNoticeSchema,
  giveNoticeResponseSchema,
  settlementPreviewQuerySchema,
  settlementPreviewResponseSchema,
  endLeaseSchema,
  endLeaseResponseSchema,
  deleteAccountRequestSchema,
  deleteAccountResponseSchema,
  runBillingSchema,
  issueReadyBillsSchema,
  meterReadingInputSchema,
  billResponseSchema,
  addAdjustmentSchema,
  waiveLateFeeSchema,
  voidBillSchema,
  duesResponseSchema,
  idParam,
  listNotificationsQuerySchema,
  notificationsListResponseSchema,
  unreadCountResponseSchema,
  markReadResponseSchema,
  markAllReadResponseSchema,
  notificationPreferencesResponseSchema,
  updateNotificationPreferencesRequestSchema,
  pushSubscriptionRequestSchema,
  pushSubscriptionResponseSchema,
  deletePushSubscriptionRequestSchema,
  deletePushSubscriptionResponseSchema,
  createMaintenanceRequestSchema,
  listMaintenanceQuerySchema,
  assignMaintenanceSchema,
  maintenanceStatusChangeSchema,
  maintenanceCommentSchema,
  maintenanceRequestEnvelopeSchema,
  maintenanceDetailEnvelopeSchema,
  maintenanceEventEnvelopeSchema,
  maintenanceRequestsListEnvelopeSchema,
  listNoticesQuerySchema,
  noticesListResponseSchema,
  createNoticeRequestSchema,
  updateNoticeRequestSchema,
  noticeResponseSchema,
  deleteNoticeResponseSchema,
  documentsListResponseSchema,
  createDocumentRequestSchema,
  documentResponseSchema,
  deleteDocumentResponseSchema,
  uploadFileMultipartSchema,
  uploadFileEnvelopeSchema,
  signedUrlQuerySchema,
  signedUrlEnvelopeSchema,
  signedUrlRenderingEnvelopeSchema,
  landlordDashboardQuerySchema,
  landlordDashboardResponseSchema,
  caretakerDashboardResponseSchema,
  tenantDashboardResponseSchema,
  createStatementRequestSchema,
  createStatementResponseSchema,
  adminOrgsQuerySchema,
  adminOrgsResponseSchema,
  suspendOrgRequestSchema,
  reactivateOrgRequestSchema,
  adminOrgStatusResponseSchema,
  adminHealthResponseSchema,
} = shared;

// Schemas with `.meta({ id })` in packages/shared become named components automatically.
const registry = new OpenAPIRegistry();

const json = (schema) => ({ 'application/json': { schema } });
const errorResponse = (description) => ({ description, content: json(errorBodySchema) });

registry.registerPath({
  method: 'get',
  path: '/api/health',
  tags: ['Health'],
  summary: 'Liveness probe',
  description: 'Bare body (no `data` envelope). `release` is the git SHA of the running image.',
  responses: {
    200: { description: 'The process is up.', content: json(healthResponseSchema) },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/ready',
  tags: ['Health'],
  summary: 'Readiness probe',
  description:
    'Bare body (no `data` envelope). 200 when Postgres and Redis both answer within 1 s; otherwise 503 with the same shape.',
  responses: {
    200: { description: 'Ready.', content: json(readyResponseSchema) },
    503: {
      description: 'A dependency did not answer in time.',
      content: json(readyResponseSchema),
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/public-config',
  tags: ['Config'],
  summary: 'Public runtime config for the web app',
  description: 'No auth. Values are public by design; `null` when not configured.',
  responses: {
    200: { description: 'The config.', content: json(publicConfigResponseSchema) },
    500: errorResponse('Unexpected error.'),
  },
});

// ── Organisation & Staff ─────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/org',
  tags: ['Organization'],
  summary: 'Get organization details',
  responses: {
    200: { description: 'Organization details.', content: json(orgDetailResponseSchema) },
    401: errorResponse('Unauthenticated'),
    404: errorResponse('Not found'),
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/org',
  tags: ['Organization'],
  summary: 'Update organization name (Landlord only)',
  request: {
    body: { content: json(updateOrgRequestSchema) },
  },
  responses: {
    200: { description: 'Updated organization details.', content: json(orgDetailResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/org/members',
  tags: ['Organization'],
  summary: 'List organization members with caretaker buildings (Landlord only)',
  responses: {
    200: { description: 'Member list.', content: json(orgMembersResponseSchema) },
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/org/members/{membershipId}/buildings',
  tags: ['Organization'],
  summary: 'Update caretaker assigned buildings (Landlord only)',
  request: {
    body: { content: json(updateCaretakerBuildingsRequestSchema) },
  },
  responses: {
    200: { description: 'Assigned buildings updated.' },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Member not found'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/org/members/{membershipId}',
  tags: ['Organization'],
  summary: 'Remove caretaker membership (Landlord only)',
  responses: {
    200: { description: 'Caretaker removed.' },
    400: errorResponse('Cannot remove landlord or tenant'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Member not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/org/invites',
  tags: ['Organization'],
  summary: 'Invite a caretaker (Landlord only)',
  request: {
    body: { content: json(inviteCaretakerRequestSchema) },
  },
  responses: {
    201: { description: 'Invitation created.' },
    400: errorResponse('Validation failed'),
    403: errorResponse('Not the landlord (FORBIDDEN), or email not verified yet (EMAIL_NOT_VERIFIED)'),
    409: errorResponse('Active invitation exists'),
    429: errorResponse('More than 50 staff invites in 24 hours for this organisation (RATE_LIMITED)'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/org/invites',
  tags: ['Organization'],
  summary: 'List pending organization invites (Landlord only)',
  responses: {
    200: { description: 'Pending invites list.', content: json(orgInvitesResponseSchema) },
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/org/invites/{id}',
  tags: ['Organization'],
  summary: 'Revoke an invitation (Landlord only)',
  responses: {
    200: { description: 'Invitation revoked.' },
    403: errorResponse('Forbidden'),
    404: errorResponse('Invitation not found'),
  },
});

// ── Buildings & Units ────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/buildings',
  tags: ['Buildings'],
  summary: 'List buildings scoped by role',
  responses: {
    200: { description: 'Buildings list.', content: json(buildingsListResponseSchema) },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/buildings',
  tags: ['Buildings'],
  summary: 'Create building (Landlord only)',
  request: {
    body: { content: json(createBuildingRequestSchema) },
  },
  responses: {
    201: { description: 'Building created.', content: json(buildingResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Not the landlord (FORBIDDEN), or email not verified yet (EMAIL_NOT_VERIFIED)'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/buildings/{id}',
  tags: ['Buildings'],
  summary: 'Get building details',
  responses: {
    200: { description: 'Building details.', content: json(buildingResponseSchema) },
    404: errorResponse('Building not found'),
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/buildings/{id}',
  tags: ['Buildings'],
  summary: 'Update building settings (Landlord only)',
  request: {
    body: { content: json(updateBuildingRequestSchema) },
  },
  responses: {
    200: { description: 'Building updated.', content: json(buildingResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Building not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/buildings/{id}/archive',
  tags: ['Buildings'],
  summary: 'Archive building (Landlord only)',
  responses: {
    200: { description: 'Building archived.' },
    403: errorResponse('Forbidden'),
    409: errorResponse('Active leases exist'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/buildings/{id}/units',
  tags: ['Units'],
  summary: 'List units for building (Landlord and assigned Caretakers)',
  responses: {
    200: { description: 'Units list.', content: json(unitsListResponseSchema) },
    403: errorResponse('Forbidden'),
    404: errorResponse('Building not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/buildings/{id}/units',
  tags: ['Units'],
  summary: 'Create unit in building (Landlord only)',
  request: {
    body: { content: json(createUnitRequestSchema) },
  },
  responses: {
    201: { description: 'Unit created.', content: json(unitResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    409: errorResponse('Duplicate label'),
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/units/{id}',
  tags: ['Units'],
  summary: 'Update unit (Landlord only)',
  request: {
    body: { content: json(updateUnitRequestSchema) },
  },
  responses: {
    200: { description: 'Unit updated.', content: json(unitResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Unit not found'),
    409: errorResponse('Duplicate label'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/units/{id}/archive',
  tags: ['Units'],
  summary: 'Archive unit (Landlord only)',
  responses: {
    200: { description: 'Unit archived.' },
    403: errorResponse('Forbidden'),
    409: errorResponse('Active lease exists'),
  },
});

// ── Leases & Tenants ────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/leases',
  tags: ['Leases'],
  summary: 'List leases (Landlord sees all, Caretaker sees assigned)',
  responses: {
    200: { description: 'Leases list.', content: json(leasesListResponseSchema) },
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/leases',
  tags: ['Leases'],
  summary: 'Create lease and invite tenant (Landlord only)',
  request: {
    body: { content: json(createLeaseSchema) },
  },
  responses: {
    201: { description: 'Lease created.', content: json(singleLeaseResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Not the landlord (FORBIDDEN), or email not verified yet (EMAIL_NOT_VERIFIED)'),
    404: errorResponse('Unit not found'),
    409: errorResponse('Unit already has active or pending lease'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/leases/active',
  tags: ['Leases'],
  summary: 'Get active lease for current tenant or unit',
  request: {
    query: getActiveLeaseQuerySchema,
  },
  responses: {
    200: { description: 'Active lease details.', content: json(singleLeaseResponseSchema) },
    400: errorResponse('Validation failed'),
    404: errorResponse('No active lease found'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/leases/{id}',
  tags: ['Leases'],
  summary: 'Get lease details',
  responses: {
    200: { description: 'Lease details.', content: json(singleLeaseResponseSchema) },
    404: errorResponse('Lease not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/leases/{id}/deposit',
  tags: ['Leases'],
  summary: 'Record deposit entry (Landlord only)',
  request: {
    body: { content: json(recordDepositSchema) },
  },
  responses: {
    201: { description: 'Deposit recorded.', content: json(depositEntryResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Lease not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/leases/{id}/resend-invite',
  tags: ['Leases'],
  summary: 'Resend tenant invite (Landlord only)',
  responses: {
    200: { description: 'Invite resent.' },
    403: errorResponse('Not the landlord (FORBIDDEN), or email not verified yet (EMAIL_NOT_VERIFIED)'),
    404: errorResponse('Lease not found'),
    409: errorResponse('Lease is no longer pending'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/leases/{id}/notice',
  tags: ['Leases'],
  summary: 'Give move-out notice (Landlord, or a tenant of the lease)',
  request: {
    body: { content: json(giveNoticeSchema) },
  },
  responses: {
    200: { description: 'Lease is on notice.', content: json(giveNoticeResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Lease not found'),
    409: errorResponse('Lease is not active'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/leases/{id}/settlement-preview',
  tags: ['Leases'],
  summary: 'Preview the move-out settlement for a date (Landlord only, writes nothing)',
  request: {
    query: settlementPreviewQuerySchema,
  },
  responses: {
    200: { description: 'Rule 7 settlement.', content: json(settlementPreviewResponseSchema) },
    400: errorResponse(
      'Validation failed (moveOutDate before the lease start, in a later month than the current Dhaka month, or before the month of the latest bill; moveOutReading missing or too low on a submeter unit)',
    ),
    403: errorResponse('Forbidden'),
    404: errorResponse('Lease not found'),
    409: errorResponse('Lease is not active or on notice'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/leases/{id}/end',
  tags: ['Leases'],
  summary:
    'End the lease: prorated final bill (or proration lines on an issued one), settlement, bills settled from deposit and credit, deposit entries and PDF (Landlord only)',
  request: {
    body: { content: json(endLeaseSchema) },
  },
  responses: {
    200: { description: 'Lease ended.', content: json(endLeaseResponseSchema) },
    400: errorResponse(
      'Validation failed (moveOutDate before the lease start, in a later month than the current Dhaka month, or before the month of the latest bill; moveOutReading missing or too low on a submeter unit)',
    ),
    403: errorResponse('Forbidden'),
    404: errorResponse('Lease not found'),
    409: errorResponse('Lease is not active or on notice'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/me',
  tags: ['Auth'],
  summary: 'Delete the signed-in account (anonymises the user, removes memberships)',
  request: {
    body: { content: json(deleteAccountRequestSchema) },
  },
  responses: {
    200: { description: 'Account deleted.', content: json(deleteAccountResponseSchema) },
    400: errorResponse('Confirmation missing, or password over 256 characters'),
    401: errorResponse('Wrong password'),
    409: errorResponse('Landlord must transfer the organisation first'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/tenants/{membershipId}/history',
  tags: ['Tenants'],
  summary: 'Get tenant full history (Landlord only)',
  responses: {
    200: { description: 'Tenant history details.' },
    403: errorResponse('Forbidden'),
    404: errorResponse('Tenant membership not found'),
  },
});

// ── Billing ──────────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'post',
  path: '/api/billing/generate',
  tags: ['Billing'],
  summary: 'Generate monthly bills for a building (Landlord only)',
  request: {
    body: { content: json(runBillingSchema) },
  },
  responses: {
    200: { description: 'Generated bills summary.' },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/billing/issue-ready',
  tags: ['Billing'],
  summary: 'Batch issue ready bills for a building (Landlord only)',
  request: {
    body: { content: json(issueReadyBillsSchema) },
  },
  responses: {
    200: { description: 'Issued bills count.' },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/readings',
  tags: ['Billing'],
  summary: 'Get meter readings grid for a building (Landlord/Caretaker)',
  responses: {
    200: { description: 'Meter readings grid.' },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/readings',
  tags: ['Billing'],
  summary: 'Enter meter reading (Landlord/Caretaker)',
  request: {
    body: { content: json(meterReadingInputSchema) },
  },
  responses: {
    200: { description: 'Meter reading entered.' },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/bills',
  tags: ['Billing'],
  summary: 'List bills (Landlord/Caretaker/Tenant)',
  responses: {
    200: { description: 'List of bills.' },
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/bills/{id}',
  tags: ['Billing'],
  summary: 'Get single bill details',
  responses: {
    200: { description: 'Bill details.', content: json(billResponseSchema) },
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Bill not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/bills/{id}/issue',
  tags: ['Billing'],
  summary: 'Issue a draft bill (Landlord only)',
  responses: {
    200: { description: 'Bill issued.', content: json(billResponseSchema) },
    400: errorResponse('Cannot issue without reading or already issued'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Bill not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/bills/{id}/adjustments',
  tags: ['Billing'],
  summary: 'Add an adjustment line to a bill (Landlord only)',
  request: {
    body: { content: json(addAdjustmentSchema) },
  },
  responses: {
    200: { description: 'Adjustment added.', content: json(billResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Bill not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/bills/{id}/waive-late-fee',
  tags: ['Billing'],
  summary: 'Waive late fee on a bill (Landlord only)',
  request: {
    body: { content: json(waiveLateFeeSchema) },
  },
  responses: {
    200: { description: 'Late fee waived.', content: json(billResponseSchema) },
    400: errorResponse('Validation failed'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Bill not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/bills/{id}/void',
  tags: ['Billing'],
  summary: 'Void an issued bill (Landlord only)',
  request: {
    body: { content: json(voidBillSchema) },
  },
  responses: {
    200: { description: 'Bill voided.', content: json(billResponseSchema) },
    400: errorResponse('Validation failed or has payments'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Bill not found'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/dues',
  tags: ['Billing'],
  summary: 'Get dues for logged-in tenant (Tenant only)',
  responses: {
    200: { description: 'Dues summary.', content: json(duesResponseSchema) },
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
  },
});

// ── Notifications & Push ─────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/notifications',
  tags: ['Notifications'],
  summary: 'List notifications for current user',
  request: {
    query: listNotificationsQuerySchema,
  },
  responses: {
    200: { description: 'Paginated notifications list.', content: json(notificationsListResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/notifications/unread-count',
  tags: ['Notifications'],
  summary: 'Get unread notification count for current user',
  responses: {
    200: { description: 'Unread notification count.', content: json(unreadCountResponseSchema) },
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/notifications/{id}/read',
  tags: ['Notifications'],
  summary: 'Mark a notification as read',
  request: {
    params: idParam,
  },
  responses: {
    200: { description: 'Notification marked as read.', content: json(markReadResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    404: errorResponse('Notification not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/notifications/read-all',
  tags: ['Notifications'],
  summary: 'Mark all unread notifications as read',
  responses: {
    200: {
      description: 'All unread notifications marked as read.',
      content: json(markAllReadResponseSchema),
    },
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/notification-preferences',
  tags: ['Notifications'],
  summary: 'Get notification preferences for current user',
  responses: {
    200: {
      description: 'Resolved notification preferences.',
      content: json(notificationPreferencesResponseSchema),
    },
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/notification-preferences',
  tags: ['Notifications'],
  summary: 'Update notification preferences for current user',
  request: {
    body: { content: json(updateNotificationPreferencesRequestSchema) },
  },
  responses: {
    200: {
      description: 'Updated notification preferences.',
      content: json(notificationPreferencesResponseSchema),
    },
    400: errorResponse('Validation failed or attempted to disable a locked notification type'),
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/push/subscriptions',
  tags: ['Notifications'],
  summary: 'Register or refresh a Web Push subscription',
  request: {
    body: { content: json(pushSubscriptionRequestSchema) },
  },
  responses: {
    201: { description: 'Push subscription registered.', content: json(pushSubscriptionResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/push/subscriptions',
  tags: ['Notifications'],
  summary: 'Delete a Web Push subscription owned by current user',
  request: {
    body: { content: json(deletePushSubscriptionRequestSchema) },
  },
  responses: {
    200: { description: 'Push subscription deleted.', content: json(deletePushSubscriptionResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
  },
});

// ── Maintenance ──────────────────────────────────────────────────────────────

registry.registerPath({
  method: 'post',
  path: '/api/maintenance',
  tags: ['Maintenance'],
  summary: 'Create a maintenance request (Tenant only)',
  request: {
    body: { content: json(createMaintenanceRequestSchema) },
  },
  responses: {
    201: { description: 'Maintenance request created.', content: json(maintenanceRequestEnvelopeSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Lease or photo file not found'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/maintenance',
  tags: ['Maintenance'],
  summary: 'List maintenance requests scoped by role',
  request: {
    query: listMaintenanceQuerySchema,
  },
  responses: {
    200: {
      description: 'Paginated maintenance requests list.',
      content: json(maintenanceRequestsListEnvelopeSchema),
    },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/maintenance/{id}',
  tags: ['Maintenance'],
  summary: 'Get maintenance request details with timeline',
  request: {
    params: idParam,
  },
  responses: {
    200: { description: 'Maintenance request details.', content: json(maintenanceDetailEnvelopeSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Maintenance request not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/maintenance/{id}/assign',
  tags: ['Maintenance'],
  summary: 'Assign a caretaker to a maintenance request (Landlord or Caretaker)',
  request: {
    params: idParam,
    body: { content: json(assignMaintenanceSchema) },
  },
  responses: {
    200: { description: 'Maintenance request assigned.', content: json(maintenanceRequestEnvelopeSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Maintenance request or caretaker not found'),
    409: errorResponse('Invalid transition'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/maintenance/{id}/status',
  tags: ['Maintenance'],
  summary: 'Transition maintenance request status',
  request: {
    params: idParam,
    body: { content: json(maintenanceStatusChangeSchema) },
  },
  responses: {
    200: { description: 'Maintenance status updated.', content: json(maintenanceRequestEnvelopeSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Maintenance request not found'),
    409: errorResponse('Invalid transition'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/maintenance/{id}/comments',
  tags: ['Maintenance'],
  summary: 'Add a comment to a maintenance request',
  request: {
    params: idParam,
    body: { content: json(maintenanceCommentSchema) },
  },
  responses: {
    201: { description: 'Comment added.', content: json(maintenanceEventEnvelopeSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Maintenance request or file not found'),
  },
});

// ── Notices & Documents ──────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/notices',
  tags: ['Notices'],
  summary: 'List active building notices visible to the caller',
  request: {
    query: listNoticesQuerySchema,
  },
  responses: {
    200: { description: 'Paginated notices list.', content: json(noticesListResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/notices',
  tags: ['Notices'],
  summary: 'Create a building notice (Landlord or assigned Caretaker)',
  request: {
    body: { content: json(createNoticeRequestSchema) },
  },
  responses: {
    201: { description: 'Notice created.', content: json(noticeResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Building not found'),
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/notices/{id}',
  tags: ['Notices'],
  summary: 'Update a building notice (Landlord or assigned Caretaker)',
  request: {
    params: idParam,
    body: { content: json(updateNoticeRequestSchema) },
  },
  responses: {
    200: { description: 'Notice updated.', content: json(noticeResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Notice not found'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/notices/{id}',
  tags: ['Notices'],
  summary: 'Soft-delete a building notice (Landlord only)',
  request: {
    params: idParam,
  },
  responses: {
    200: { description: 'Notice deleted.', content: json(deleteNoticeResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Notice not found'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/leases/{id}/documents',
  tags: ['Documents'],
  summary: 'List documents for a lease (Landlord or lease Tenant; hidden from Caretaker)',
  request: {
    params: idParam,
  },
  responses: {
    200: { description: 'Lease documents list.', content: json(documentsListResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    404: errorResponse('Lease not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/leases/{id}/documents',
  tags: ['Documents'],
  summary: 'Attach an uploaded document file to a lease (Landlord or lease Tenant; hidden from Caretaker)',
  request: {
    params: idParam,
    body: { content: json(createDocumentRequestSchema) },
  },
  responses: {
    201: { description: 'Document attached.', content: json(documentResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    404: errorResponse('Lease or file not found'),
    409: errorResponse('File is already attached to a document'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/documents/{id}',
  tags: ['Documents'],
  summary: 'Delete a document and its underlying file/object (Landlord only; hidden from Caretaker)',
  request: {
    params: idParam,
  },
  responses: {
    200: { description: 'Document deleted.', content: json(deleteDocumentResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Document not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/files',
  tags: ['Files'],
  summary: 'Upload a file (document, maintenance photo or payment proof) before attaching it',
  description:
    'Multipart. The type is sniffed from the bytes (PDF, JPEG, PNG); images are re-encoded (EXIF stripped, max 2000 px) ' +
    'with a 400 px thumbnail and stored as `authenticated` (never public). Per-user limit: 30 uploads per 10 minutes.',
  request: {
    body: { content: { 'multipart/form-data': { schema: uploadFileMultipartSchema } } },
  },
  responses: {
    201: { description: 'File stored.', content: json(uploadFileEnvelopeSchema) },
    400: errorResponse('Validation failed (no file, missing or invalid kind)'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Role may not upload this kind'),
    413: errorResponse('File exceeds 5 MB (PAYLOAD_TOO_LARGE)'),
    415: errorResponse('Not a PDF, JPEG or PNG, or an image over 40 megapixels (UNSUPPORTED_MEDIA_TYPE)'),
    429: errorResponse('Too many uploads (RATE_LIMITED)'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/files/{id}/url',
  tags: ['Files'],
  summary: 'Expiring signed download URL (5 min) after a per-kind permission check',
  description: '`variant=thumb` returns the 400 px thumbnail of an image. The URL is never stored or logged.',
  request: {
    params: idParam,
    query: signedUrlQuerySchema,
  },
  responses: {
    200: { description: 'Signed URL.', content: json(signedUrlEnvelopeSchema) },
    202: {
      description: 'Statement PDF is still rendering.',
      content: json(signedUrlRenderingEnvelopeSchema),
    },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('File not found or not yours'),
  },
});

// ── Dashboards & Reports ─────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/dashboard/landlord',
  tags: ['Dashboards'],
  summary:
    'Landlord dashboard summary (monthly billed/collected, arrears, occupancy, open requests, 6m history)',
  request: {
    query: landlordDashboardQuerySchema,
  },
  responses: {
    200: { description: 'Landlord dashboard summary.', content: json(landlordDashboardResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Organization not found'),
    423: errorResponse('Organization suspended (ORG_SUSPENDED)'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/dashboard/caretaker',
  tags: ['Dashboards'],
  summary: 'Caretaker dashboard summary scoped to assigned buildings',
  responses: {
    200: { description: 'Caretaker dashboard summary.', content: json(caretakerDashboardResponseSchema) },
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Organization not found'),
    423: errorResponse('Organization suspended (ORG_SUSPENDED)'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/dashboard/tenant',
  tags: ['Dashboards'],
  summary: 'Tenant dashboard summary scoped to own live leases',
  responses: {
    200: { description: 'Tenant dashboard summary.', content: json(tenantDashboardResponseSchema) },
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Organization not found'),
    423: errorResponse('Organization suspended (ORG_SUSPENDED)'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/reports/statements',
  tags: ['Reports'],
  summary:
    'Queue PDF generation for a monthly building statement or lease date-range statement (Landlord only)',
  request: {
    body: { content: json(createStatementRequestSchema) },
  },
  responses: {
    202: { description: 'Statement render queued.', content: json(createStatementResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Building or lease not found'),
    423: errorResponse('Organization suspended (ORG_SUSPENDED)'),
  },
});

// ── Platform Admin ───────────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/admin/orgs',
  tags: ['Admin'],
  summary: 'List organizations with non-personal usage metrics (Platform Admin only)',
  request: {
    query: adminOrgsQuerySchema,
  },
  responses: {
    200: { description: 'Paginated organization usage overview.', content: json(adminOrgsResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/admin/orgs/{id}/suspend',
  tags: ['Admin'],
  summary: 'Suspend an active organization and queue landlord notification (Platform Admin only)',
  request: {
    params: idParam,
    body: { content: json(suspendOrgRequestSchema) },
  },
  responses: {
    200: { description: 'Organization suspended.', content: json(adminOrgStatusResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Organization not found'),
    409: errorResponse('Invalid transition (INVALID_TRANSITION)'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/admin/orgs/{id}/reactivate',
  tags: ['Admin'],
  summary: 'Reactivate a suspended organization (Platform Admin only)',
  request: {
    params: idParam,
    body: { content: json(reactivateOrgRequestSchema) },
  },
  responses: {
    200: { description: 'Organization reactivated.', content: json(adminOrgStatusResponseSchema) },
    400: errorResponse('Validation failed'),
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
    404: errorResponse('Organization not found'),
    409: errorResponse('Invalid transition (INVALID_TRANSITION)'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/admin/health',
  tags: ['Admin'],
  summary:
    'System health overview across jobs, failed outbox, payment intents, and org counts (Platform Admin only)',
  responses: {
    200: { description: 'System health overview.', content: json(adminHealthResponseSchema) },
    401: errorResponse('Unauthenticated'),
    403: errorResponse('Forbidden'),
  },
});

const document = new OpenApiGeneratorV31(registry.definitions).generateDocument({
  openapi: '3.1.0',
  info: {
    title: 'BasaManager API',
    version: '0.1.0',
    description:
      'Generated from packages/shared by scripts/openapi.mjs. Do not edit by hand. Conventions: .agent/04-API.md.',
  },
  servers: [{ url: '/' }],
});

// Format with the repo's Prettier config so `prettier --check .` agrees with the generated file.
const prettierOptions = (await prettier.resolveConfig(outFile)) ?? {};
const output = await prettier.format(JSON.stringify(document), {
  ...prettierOptions,
  parser: 'json',
});
JSON.parse(output);

if (process.argv.includes('--check')) {
  const current = existsSync(outFile) ? readFileSync(outFile, 'utf8').replace(/\r\n/g, '\n') : '';
  if (current !== output) {
    process.stderr.write('docs/reference/openapi.json is out of date: run `pnpm openapi`.\n');
    process.exit(1);
  }
  process.stdout.write('docs/reference/openapi.json is up to date.\n');
} else {
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, output);
  process.stdout.write(`Wrote ${outFile}\n`);
}
