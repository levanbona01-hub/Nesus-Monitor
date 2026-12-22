/**
 * Nexus Monitor web dashboard host.
 * Serves the static browser UI from ./public.
 * The separate pi-monitoring-api Worker remains responsible for API and D1.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" || request.method === "HEAD") {
      if (url.pathname === "/") {
        url.pathname = "/index.html";
      } else if (url.pathname === "/admin") {
        url.pathname = "/admin.html";
      } else if (url.pathname === "/member") {
        url.pathname = "/member.html";
      }
    }

    return env.ASSETS.fetch(new Request(url.toString(), request));
  }
};
