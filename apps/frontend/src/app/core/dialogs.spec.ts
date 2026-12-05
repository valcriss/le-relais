import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';
import { ApiProblem, AuthApi } from './api';
import { ConfirmDialog, Dialogs, ReauthDialog } from './dialogs';

describe('Dialogs', () => {
  function setup(closedWith: unknown) {
    const open = vi.fn(() => ({ afterClosed: () => of(closedWith) }));
    TestBed.configureTestingModule({ providers: [{ provide: MatDialog, useValue: { open } }] });
    return { dialogs: TestBed.inject(Dialogs), open };
  }

  it('confirm : vrai seulement si l’utilisateur valide', async () => {
    const yes = setup(true);
    expect(await yes.dialogs.confirm({ title: 't', message: 'm', confirmLabel: 'ok' })).toBe(true);
    TestBed.resetTestingModule();
    const no = setup(false);
    expect(await no.dialogs.confirm({ title: 't', message: 'm', confirmLabel: 'ok' })).toBe(false);
    TestBed.resetTestingModule();
    const dismissed = setup(undefined);
    expect(await dismissed.dialogs.confirm({ title: 't', message: 'm', confirmLabel: 'ok' })).toBe(
      false,
    );
  });

  it('withReauth : exécute directement si la réauthentification est récente', async () => {
    const { dialogs, open } = setup(true);
    expect(await dialogs.withReauth(async () => 'ok')).toBe('ok');
    expect(open).not.toHaveBeenCalled();
  });

  it('withReauth : propage les autres erreurs', async () => {
    const { dialogs } = setup(true);
    await expect(
      dialogs.withReauth(async () => {
        throw new ApiProblem(403, 'forbidden', 'x');
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      dialogs.withReauth(async () => {
        throw new Error('x');
      }),
    ).rejects.toThrow('x');
  });

  it('withReauth : redemande un code puis rejoue l’action une seule fois', async () => {
    const { dialogs, open } = setup(true);
    const action = vi
      .fn()
      .mockRejectedValueOnce(new ApiProblem(403, 'reauth_required', 'x'))
      .mockResolvedValueOnce('fait');
    expect(await dialogs.withReauth(action)).toBe('fait');
    expect(open).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('withReauth : abandon si la réauthentification est refusée', async () => {
    const { dialogs } = setup(false);
    const action = vi.fn().mockRejectedValue(new ApiProblem(403, 'reauth_required', 'x'));
    expect(await dialogs.withReauth(action)).toBeUndefined();
    expect(action).toHaveBeenCalledTimes(1);
  });
});

describe('ReauthDialog', () => {
  function setup(stepUp: () => Promise<void>) {
    const close = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthApi, useValue: { stepUp } },
        { provide: MatDialogRef, useValue: { close } },
      ],
    });
    const f = TestBed.createComponent(ReauthDialog);
    f.detectChanges();
    const c = f.componentInstance as unknown as {
      code: { setValue(v: string): void };
      error(): string;
      busy(): boolean;
      submit(e: Event): Promise<void>;
    };
    return { f, c, close };
  }

  it('refuse un code mal formé sans appeler le serveur', async () => {
    const stepUp = vi.fn();
    const { c, close } = setup(stepUp);
    c.code.setValue('12');
    await c.submit(new Event('submit'));
    expect(c.error()).toContain('6 chiffres');
    expect(stepUp).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('ferme avec succès quand le serveur accepte', async () => {
    const stepUp = vi.fn().mockResolvedValue(undefined);
    const { c, close } = setup(stepUp);
    c.code.setValue('123456');
    await c.submit(new Event('submit'));
    expect(stepUp).toHaveBeenCalledWith('123456');
    expect(close).toHaveBeenCalledWith(true);
  });

  it('affiche l’erreur du serveur et reste ouvert', async () => {
    const { c, close } = setup(() =>
      Promise.reject(new ApiProblem(401, 'invalid_credentials', 'Code invalide.')),
    );
    c.code.setValue('123456');
    await c.submit(new Event('submit'));
    expect(c.error()).toBe('Code invalide.');
    expect(c.busy()).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });
});

describe('ConfirmDialog', () => {
  it('affiche le titre, le message et l’action', () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: { title: 'Titre', message: 'Message', confirmLabel: 'Go' },
        },
        { provide: MatDialogRef, useValue: { close: vi.fn() } },
      ],
    });
    const f = TestBed.createComponent(ConfirmDialog);
    f.detectChanges();
    const text = (f.nativeElement as HTMLElement).textContent;
    expect(text).toContain('Titre');
    expect(text).toContain('Message');
    expect(text).toContain('Go');
  });
});
