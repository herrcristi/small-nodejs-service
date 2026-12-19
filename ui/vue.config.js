export default {
  devServer: {
    port: process.env.SMALL_UI_PORT || process.env.VUE_APP_SMALL_UI_PORT,
    // the security headers of the pages (as the host of the production build sends them, README.details.md "The UI in production");
    // the content security policy is only in the production build (public/index.html): the development server runs
    // its own scripts (eval, the reload of the changes)
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  },
};
