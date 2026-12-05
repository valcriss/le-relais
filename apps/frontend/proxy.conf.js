// Proxy de développement : l'API est servie sous la même origine que la SPA (cookies, CSRF par origine).
module.exports = {
  '/api': {
    target: process.env.RELAIS_API_URL ?? 'http://127.0.0.1:3000',
    secure: false,
    changeOrigin: false,
  },
};
