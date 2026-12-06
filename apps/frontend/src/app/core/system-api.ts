import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { BackupKeyView, BackupSettings, BackupView, SystemStatus } from '@relais/contracts';
import { firstValueFrom } from 'rxjs';
import { toProblem } from './api';

const BASE = '/api/v1';
const seg = encodeURIComponent;

/** Client typé du lot 8 : supervision, maintenance, mode sécurisé et sauvegardes (administrateur). */
@Injectable({ providedIn: 'root' })
export class SystemApi {
  private readonly http = inject(HttpClient);

  private async call<T>(req: Promise<T>): Promise<T> {
    try {
      return await req;
    } catch (e) {
      throw toProblem(e);
    }
  }
  private get<T>(p: string) {
    return this.call(firstValueFrom(this.http.get<T>(BASE + p)));
  }
  private post<T>(p: string, body: unknown = {}) {
    return this.call(firstValueFrom(this.http.post<T>(BASE + p, body)));
  }

  status = () => this.get<SystemStatus>('/system/status');
  startMaintenance = () => this.post<void>('/system/maintenance/start');
  endMaintenance = () => this.post<void>('/system/maintenance/end');
  releaseSafeMode = () => this.post<void>('/system/safe-mode/release');

  backups = async () => (await this.get<{ backups: BackupView[] }>('/backups')).backups;
  createBackup = () => this.post<BackupView>('/backups');
  verifyBackup = (name: string) => this.post<unknown>(`/backups/${seg(name)}/verify`);
  setProtected = (name: string, value: boolean) =>
    this.call(
      firstValueFrom(
        this.http.patch<BackupView>(`${BASE}/backups/${seg(name)}`, { protected: value }),
      ),
    );
  deleteBackup = (name: string) =>
    this.call(firstValueFrom(this.http.delete<void>(`${BASE}/backups/${seg(name)}`)));
  saveSettings = (s: BackupSettings) =>
    this.call(firstValueFrom(this.http.put<BackupSettings>(`${BASE}/backups/settings`, s)));
  key = () => this.post<BackupKeyView>('/backups/key');
  downloadUrl = (name: string) => `${BASE}/backups/${seg(name)}/download`;
  /** Sonde d'un octet : déclenche la demande de ré-authentification avant le vrai téléchargement. */
  probeDownload = async (name: string) => {
    await this.call(
      firstValueFrom(
        this.http.get(this.downloadUrl(name), {
          headers: { Range: 'bytes=0-0' },
          responseType: 'blob',
        }),
      ),
    );
  };
}
