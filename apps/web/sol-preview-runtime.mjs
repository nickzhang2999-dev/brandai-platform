import fs from "node:fs";

// CDS can fall back to a source checkout with the same SHA, queue and schema.
// Check the Sol-only image outside /app, including when its entrypoint is bypassed.
// A successful check does not attest the control-plane image digest or other roles.
export function assertSolPreviewRuntime(env = process.env, { devServer = false } = {}) {
  if (env.VITE_GIT_BRANCH !== "df-2-sol" && env.CDS_BRANCH_NAME !== "df-2-sol" &&
      env.NOVART_DATA_SCOPE !== "novart_preview_df_2_sol" && env.BRANDAI_QUEUE_PREFIX !== "brandai-df-2-sol") return;
  if (env.VITE_GIT_BRANCH !== "df-2-sol" || (env.CDS_BRANCH_NAME && env.CDS_BRANCH_NAME !== "df-2-sol") ||
      env.NOVART_DATA_SCOPE !== "novart_preview_df_2_sol" || env.BRANDAI_QUEUE_PREFIX !== "brandai-df-2-sol") {
    throw new Error("Sol preview branch and isolation settings do not agree.");
  }
  if (devServer || env.NODE_ENV !== "production") {
    throw new Error("Sol preview cannot start in development mode. Check the deployed image.");
  }
  const sha = env.CDS_COMMIT_SHA;
  let matches = false;
  try {
    matches = /^[a-f0-9]{40}$/.test(sha ?? "") && fs.readFileSync("/opt/sol/image-revision", "utf8").trim() === sha;
  } catch { /* Report only a fixed diagnostic. */ }
  if (!matches) throw new Error("Sol preview requires the prebuilt sol-pilot image for this commit.");

  if (env.SOL_DSH_EXECUTABLE !== "/opt/sol/sol-session" || env.SOL_DSH_NODE !== "/opt/sol/node" ||
      env.SOL_DSH_SIDECAR !== "/opt/sol/sidecar.mjs" || env.SOL_DSH_MODULE_ROOT !== "/opt/sol") {
    throw new Error("Sol preview DSH paths do not match the sol-pilot image.");
  }
  const { R_OK, X_OK } = fs.constants;
  try {
    for (const [file, mode] of [
      [env.SOL_DSH_EXECUTABLE, X_OK], [env.SOL_DSH_NODE, X_OK], [env.SOL_DSH_SIDECAR, R_OK],
      ["/opt/sol/node_modules/@deepseek-ai/dsh-agent/package.json", R_OK],
    ]) {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size === 0) throw new Error();
      fs.accessSync(file, mode);
    }
  } catch {
    throw new Error("Sol preview DSH runtime is missing or unusable.");
  }
}
