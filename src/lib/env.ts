// src/lib/env.ts
/**
 * Environment helpers.
 * - Throws in production runtime (VERCEL=1 or NODE_ENV=production).
 * - In GitHub Actions PR builds, WARN instead of throwing (so forked PRs don't fail).
 */

const required = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_APP_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_PRICE_PREMIUM",
  "STRIPE_PRICE_ANNUAL",
  "STRIPE_WEBHOOK_SECRET",
  "OPENAI_API_KEY",
  "TALLY_WEBHOOK_SECRET",
  "CRON_SECRET",
] as const;

const optional = [
  "NEXT_PUBLIC_AMAZON_TAG",
  "NEXT_PUBLIC_SITE_URL",
  "LVE_AI_PROJECT_ID",
  "LVE_AI_KEY_ID",
  "LVE_AI_PRODUCTION_PROJECT_ID",
  "LVE_AI_PRODUCTION_KEY_ID",
  "LVE_AI_ALLOW_SHARED_PROJECT",
  "OPENAI_MAIN_MODEL",
  "OPENAI_MINI_MODEL",
  "LVE_AI_COACH_MONTHLY_TURNS",
  "LVE_AI_COACH_MONTHLY_COST_USD",
  "STRIPE_PRICE_PRO",
  "RESEND_API_KEY",
  "RESEND_WEBHOOK_SECRET",
  "FULLSCRIPT_BASE_URL",
  "FULLSCRIPT_API_KEY",
  "LVE360_ACCESS_MODE",
  "LVE360_PUBLIC_PRICING_ENABLED",
  "LVE360_PUBLIC_SIGNUP_ENABLED",
  "LVE360_BILLING_CHECKOUT_ENABLED",
  "LVE360_INVITATION_ISSUANCE_ENABLED",
  "LVE360_FOUNDER_USER_ID",
] as const;

function isProductionRuntime() {
  if (process.env.VERCEL === "1") return true;
  if (process.env.NODE_ENV === "production") return true;
  return false;
}

function isCiPullRequest() {
  // GitHub Actions PR builds set GITHUB_ACTIONS=true and GITHUB_EVENT_NAME=pull_request
  return process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_EVENT_NAME === "pull_request";
}

export function assertEnv() {
  const missing: string[] = [];
  const missingOptional: string[] = [];

  for (const k of required) {
    if (!process.env[k]) missing.push(k);
  }
  for (const k of optional) {
    if (!process.env[k]) missingOptional.push(k);
  }

  const prod = isProductionRuntime();
  const prOnActions = isCiPullRequest();

  if (missing.length) {
    const msg = `Missing required env vars: ${missing.join(", ")}`;
    if (prod) {
      // In production, we want to fail hard so deployments are correct
      throw new Error(`❌ ${msg}`);
    }
    if (prOnActions) {
      // PR builds: warn so forks/PRs don't fail the build
      console.warn(`⚠️ [env] (PR build) ${msg}`);
    } else {
      // Local dev or other CI: warn
      console.warn(`⚠️ [env] ${msg}`);
    }
  }

  if (missingOptional.length) {
    console.warn(`⚠️ Missing optional env vars: ${missingOptional.join(", ")} (may be required for optional integrations)`);
  }
}
