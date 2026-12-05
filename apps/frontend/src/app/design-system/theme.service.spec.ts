import { TestBed } from '@angular/core/testing';
import { THEME_STORAGE_KEY, ThemeService } from './theme.service';

describe('ThemeService', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    TestBed.resetTestingModule();
  });

  it('utilise « système » (clair) par défaut', () => {
    const s = TestBed.inject(ThemeService);
    expect(s.preference()).toBe('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('applique et persiste le thème sombre', () => {
    TestBed.inject(ThemeService).set('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });

  it('relit la préférence persistée', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    const s = TestBed.inject(ThemeService);
    expect(s.effective()).toBe('dark');
  });

  it('ignore une valeur persistée invalide', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    expect(TestBed.inject(ThemeService).preference()).toBe('system');
  });

  it('suit le thème du système lorsque la préférence est « système »', () => {
    let listener: ((e: { matches: boolean }) => void) | undefined;
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: (_: string, l: typeof listener) => (listener = l),
    }));
    const s = TestBed.inject(ThemeService);
    expect(s.effective()).toBe('light');
    listener?.({ matches: true });
    expect(s.effective()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    vi.unstubAllGlobals();
  });

  it("n'échoue pas si le stockage est indisponible", () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqué');
    });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqué');
    });
    const s = TestBed.inject(ThemeService);
    s.set('dark');
    expect(s.effective()).toBe('dark');
    get.mockRestore();
    set.mockRestore();
  });
});
