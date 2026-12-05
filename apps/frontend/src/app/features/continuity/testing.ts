import type {
  ContinuityStatus,
  DeliveryView,
  Diagnostics,
  SimulationSummary,
  SimulationView,
  TemplateView,
  TestAddressView,
} from '@relais/contracts';
import { ApiProblem } from '../../core/api';
import type { ContinuityApi } from '../../core/continuity-api';

/** Données synthétiques et doublure de l'API de continuité : aucun appel réseau, aucun destinataire réel. */
export const STATUS: ContinuityStatus = {
  armed: true,
  state: 'STANDBY',
  nDays: 30,
  xDays: 7,
  sendHour: 9,
  timeZone: 'Europe/Paris',
  lastConfirmationAt: '2026-12-01T08:00:00.000Z',
  nextDueAt: '2026-12-31T08:00:00.000Z',
  maintenanceStartedAt: null,
  schedulerBlocked: false,
  mailEnabled: true,
  activation: null,
  pendingDeliveries: 0,
  incidents: 0,
  testEveryDays: 30,
  spamCheckDue: false,
  version: 1,
};

export const ADDRESSES: TestAddressView[] = [
  { id: 'a1', email: 'boite-test@exemple.test', verified: true },
  { id: 'a2', email: 'autre@exemple.test', verified: false },
];

export const DELIVERY: DeliveryView = {
  id: 'd1',
  template: 'delivery_test',
  recipient: 'boite-test@exemple.test',
  status: 'ACCEPTED',
  attempts: 1,
  error: null,
  createdAt: '2026-12-01T08:00:00.000Z',
  acceptedAt: '2026-12-01T08:00:05.000Z',
  isTest: true,
  testResult: null,
};

export const TEMPLATE: TemplateView = {
  key: 'reminder_1',
  label: 'Première relance',
  variables: ['owner.firstName', 'confirmation.url'],
  subject: 'Objet',
  text: 'Texte',
  html: '<p>Texte</p>',
  customized: true,
  version: 2,
};

export const DIAGNOSTICS: Diagnostics = {
  mailEnabled: true,
  smtp: { host: 'mailpit', port: '1025', secure: false },
  fromDomain: 'exemple.test',
  spf: { found: true, record: 'v=spf1 -all' },
  dmarc: { found: false, record: null },
  dkim: 'Non vérifiable par DNS seul.',
  notice: 'SMTP accepté ne prouve pas la réception.',
};

export const SIM: SimulationView = {
  id: 's1',
  status: 'RUNNING',
  state: 'STANDBY',
  nDays: 5,
  xDays: 2,
  virtualNow: '2026-12-01T08:00:00.000Z',
  lastConfirmationAt: '2026-12-01T08:00:00.000Z',
  nextDueAt: '2026-12-06T08:00:00.000Z',
  allowlist: ['boite-test@exemple.test'],
  createdAt: '2026-12-01T08:00:00.000Z',
  events: [{ virtualAt: '2026-12-01T08:00:00.000Z', type: 'created', detail: 'Simulation créée' }],
  deliveries: [
    {
      id: 'x1',
      template: 'confirmation_request',
      intended: 'proprietaire@exemple.test',
      used: 'boite-test@exemple.test',
      status: 'ACCEPTED',
      error: null,
    },
  ],
};

export const SIM_SUMMARY: SimulationSummary = {
  id: 's1',
  status: 'RUNNING',
  state: 'STANDBY',
  virtualNow: SIM.virtualNow,
  createdAt: SIM.createdAt,
};

export const problem = (code = 'x', message = 'Échec simulé.') =>
  new ApiProblem(409, code, message);

export type ContinuityApiMock = { [K in keyof ContinuityApi]: ReturnType<typeof vi.fn> };

export function continuityApi(
  over: Partial<Record<keyof ContinuityApi, unknown>> = {},
): ContinuityApiMock {
  return {
    status: vi.fn().mockResolvedValue(STATUS),
    saveSettings: vi.fn().mockResolvedValue({ ...STATUS, nDays: 40 }),
    arm: vi.fn().mockResolvedValue(STATUS),
    disarm: vi.fn().mockResolvedValue({ ...STATUS, armed: false }),
    confirm: vi.fn().mockResolvedValue(STATUS),
    takeover: vi.fn().mockResolvedValue(STATUS),
    startMaintenance: vi
      .fn()
      .mockResolvedValue({ ...STATUS, maintenanceStartedAt: '2026-12-02T08:00:00.000Z' }),
    endMaintenance: vi.fn().mockResolvedValue(STATUS),
    unblockScheduler: vi.fn().mockResolvedValue(STATUS),
    templates: vi
      .fn()
      .mockResolvedValue([TEMPLATE, { ...TEMPLATE, key: 'delivery_test', customized: false }]),
    saveTemplate: vi.fn().mockResolvedValue(TEMPLATE),
    resetTemplate: vi.fn().mockResolvedValue({ ...TEMPLATE, customized: false }),
    previewTemplate: vi
      .fn()
      .mockResolvedValue({ subject: 'Objet rendu', text: 'Texte rendu', html: '' }),
    testAddresses: vi.fn().mockResolvedValue(ADDRESSES),
    addTestAddress: vi.fn().mockResolvedValue(ADDRESSES[1]),
    verifyTestAddress: vi.fn().mockResolvedValue({ ...ADDRESSES[1], verified: true }),
    removeTestAddress: vi.fn().mockResolvedValue(undefined),
    runTests: vi.fn().mockResolvedValue({ enqueued: 2 }),
    deliveries: vi.fn().mockResolvedValue([DELIVERY]),
    recordResult: vi.fn().mockResolvedValue(undefined),
    retryDelivery: vi.fn().mockResolvedValue(undefined),
    diagnostics: vi.fn().mockResolvedValue(DIAGNOSTICS),
    simulations: vi.fn().mockResolvedValue([SIM_SUMMARY]),
    simulation: vi.fn().mockResolvedValue(SIM),
    createSimulation: vi.fn().mockResolvedValue(SIM),
    advanceSimulation: vi.fn().mockResolvedValue({ ...SIM, state: 'AWAITING_CONFIRMATION' }),
    confirmSimulation: vi.fn().mockResolvedValue(SIM),
    cancelSimulation: vi.fn().mockResolvedValue({ ...SIM, status: 'CANCELLED' }),
    confirmWithToken: vi.fn().mockResolvedValue({ confirmed: true }),
    ...over,
  } as unknown as ContinuityApiMock;
}

export const dialogsMock = (over: Record<string, unknown> = {}) => ({
  confirm: vi.fn().mockResolvedValue(true),
  withReauth: vi.fn(async (action: () => Promise<unknown>) => action()),
  ...over,
});
