import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applique les valeurs par défaut', () => {
    expect(loadConfig({})).toEqual({
      host: '0.0.0.0',
      port: 3000,
      logLevel: 'info',
      version: '0.0.0-dev',
    });
  });

  it("lit l'environnement", () => {
    const c = loadConfig({
      PORT: '8080',
      HOST: '127.0.0.1',
      RELAIS_LOG_LEVEL: 'debug',
      RELAIS_VERSION: '1.2.3',
    });
    expect(c).toEqual({ host: '127.0.0.1', port: 8080, logLevel: 'debug', version: '1.2.3' });
  });

  it.each(['0', '70000', 'abc', '1.5'])('rejette un PORT invalide (%s)', (port) => {
    expect(() => loadConfig({ PORT: port })).toThrow('PORT invalide');
  });

  it('rejette un niveau de log inconnu', () => {
    expect(() => loadConfig({ RELAIS_LOG_LEVEL: 'verbeux' })).toThrow('RELAIS_LOG_LEVEL invalide');
  });
});
