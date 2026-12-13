// Server-side only. Labels identify provider objects, never secrets.
export function aiBinding(env = process.env) {
  const environment = env.VERCEL_ENV === "production" ? "production"
    : env.VERCEL_ENV === "preview" ? "preview"
    : env.CI === "true" ? "ci" : env.VERCEL_ENV === "development" ? "local" : env.VERCEL || env.VERCEL_ENV ? "unknown" : "local";
  const production = environment === "production";
  const project = env.LVE_AI_PROJECT_ID?.trim();
  const key = env.LVE_AI_KEY_ID?.trim();
  const productionProject = env.LVE_AI_PRODUCTION_PROJECT_ID?.trim();
  const productionKey = env.LVE_AI_PRODUCTION_KEY_ID?.trim();
  const configured = Boolean(project || key || productionProject || productionKey);
  const valid = Boolean(project && key && productionProject && productionKey &&
    [project, productionProject].every(id => /^proj_[A-Za-z0-9_-]{3,90}$/.test(id)) &&
    [key, productionKey].every(id => /^key_[A-Za-z0-9_-]{3,90}$/.test(id)));
  const shared = env.LVE_AI_ALLOW_SHARED_PROJECT === "true";
  const matches = production ? project === productionProject && key === productionKey
    : shared || (project !== productionProject && key !== productionKey);
  // Legacy production remains available until the explicit configuration cutover.
  const allowed = environment !== "unknown" && ((valid && matches) ||
    (!configured && production));
  const version = env.VERCEL_GIT_COMMIT_SHA ?? env.GITHUB_SHA ?? "";
  return {
    allowed, environment, project: valid ? project : undefined, key: valid ? key : undefined,
    version: /^[a-f0-9]{40}$/.test(version) ? version : null,
  };
}
