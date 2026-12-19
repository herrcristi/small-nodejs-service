// the command decides the build, never the NODE_ENV of the shell (it may be set for the API, NODE_ENV=dev): Vue CLI
// keeps a NODE_ENV that is already set, so without this npm run build would make a development build
//   npm run build -> production, always
//   npm run serve -> development: the development server on this machine
const CommandNodeEnv = { build: 'production', serve: 'development' };
const command = process.argv[2]; // vue-cli-service <command>: build, serve, lint
if (CommandNodeEnv[command]) {
  process.env.NODE_ENV = CommandNodeEnv[command];
}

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
