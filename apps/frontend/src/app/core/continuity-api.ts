import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ContinuitySettingsRequest,
  ContinuityStatus,
  DeliveryView,
  Diagnostics,
  SimulationSummary,
  SimulationView,
  TemplateBody,
  TemplateView,
  TestAddressView,
  TestResult,
} from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from './api';

const BASE = '/api/v1';
const seg = encodeURIComponent;

/** Client typé de l'API de continuité, notifications et simulations (lot 4). Toute erreur devient une ApiProblem. */
@Injectable({ providedIn: 'root' })
export class ContinuityApi {
  private readonly http = inject(HttpClient);

  private async call<T>(req: Promise<T>): Promise<T> {
    try {
      return await req;
    } catch (e) {
      throw toProblem(e);
    }
  }
  private get<T>(path: string) {
    return this.call(firstValueFrom(this.http.get<T>(BASE + path)));
  }
  private post<T>(path: string, body: unknown = {}) {
    return this.call(firstValueFrom(this.http.post<T>(BASE + path, body)));
  }
  private put<T>(path: string, body: unknown) {
    return this.call(firstValueFrom(this.http.put<T>(BASE + path, body)));
  }
  private del<T>(path: string) {
    return this.call(firstValueFrom(this.http.delete<T>(BASE + path)));
  }

  // Plan de continuité
  status = () => this.get<ContinuityStatus>('/continuity');
  saveSettings = (s: ContinuitySettingsRequest) =>
    this.put<ContinuityStatus>('/continuity/settings', s);
  arm = () => this.post<ContinuityStatus>('/continuity/arm');
  disarm = () => this.post<ContinuityStatus>('/continuity/disarm');
  confirm = () => this.post<ContinuityStatus>('/continuity/confirm');
  takeover = () => this.post<ContinuityStatus>('/continuity/takeover');
  startMaintenance = () => this.post<ContinuityStatus>('/continuity/maintenance/start');
  endMaintenance = () => this.post<ContinuityStatus>('/continuity/maintenance/end');
  unblockScheduler = () => this.post<ContinuityStatus>('/continuity/scheduler/unblock');

  // Notifications
  templates = async () =>
    (await this.get<{ templates: TemplateView[] }>('/notifications/templates')).templates;
  saveTemplate = (key: string, body: TemplateBody) =>
    this.put<TemplateView>(`/notifications/templates/${seg(key)}`, body);
  resetTemplate = (key: string) => this.del<TemplateView>(`/notifications/templates/${seg(key)}`);
  previewTemplate = (key: string, body: Partial<TemplateBody>) =>
    this.post<TemplateBody>(`/notifications/templates/${seg(key)}/preview`, body);
  testAddresses = async () =>
    (await this.get<{ addresses: TestAddressView[] }>('/notifications/test-addresses')).addresses;
  addTestAddress = (email: string) =>
    this.post<TestAddressView>('/notifications/test-addresses', { email });
  verifyTestAddress = (id: string, code: string) =>
    this.post<TestAddressView>(`/notifications/test-addresses/${seg(id)}/verify`, { code });
  removeTestAddress = (id: string) => this.del<void>(`/notifications/test-addresses/${seg(id)}`);
  runTests = (template: string) =>
    this.post<{ enqueued: number }>('/notifications/tests', { template });
  deliveries = async (scope: 'real' | 'test') =>
    (await this.get<{ deliveries: DeliveryView[] }>(`/notifications/deliveries?scope=${scope}`))
      .deliveries;
  recordResult = (id: string, result: TestResult) =>
    this.post<void>(`/notifications/deliveries/${seg(id)}/result`, { result });
  retryDelivery = (id: string) => this.post<void>(`/notifications/deliveries/${seg(id)}/retry`);
  diagnostics = () => this.get<Diagnostics>('/notifications/diagnostics');

  // Simulations
  simulations = async () =>
    (await this.get<{ simulations: SimulationSummary[] }>('/simulations')).simulations;
  simulation = (id: string) => this.get<SimulationView>(`/simulations/${seg(id)}`);
  createSimulation = (nDays: number, xDays: number) =>
    this.post<SimulationView>('/simulations', { nDays, xDays });
  advanceSimulation = (id: string, body: { days?: number; toNextDeadline?: boolean }) =>
    this.post<SimulationView>(`/simulations/${seg(id)}/advance`, body);
  confirmSimulation = (id: string) => this.post<SimulationView>(`/simulations/${seg(id)}/confirm`);
  cancelSimulation = (id: string) => this.post<SimulationView>(`/simulations/${seg(id)}/cancel`);

  // Confirmation publique par jeton (aucune session)
  confirmWithToken = (token: string, simulation: boolean) =>
    this.post<{ confirmed: true }>(simulation ? '/simulation-confirmation' : '/confirmation', {
      token,
    });
}
