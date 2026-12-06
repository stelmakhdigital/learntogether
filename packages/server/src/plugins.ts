// Plugin host v0 (docs/plugins.md): a plugin is a directory with plugin.json,
// executed in a worker over one-shot RPC. It sees no token, no database, no
// keys — only the arguments the model passed and the context its declared
// capabilities allow. A hung plugin is killed; a broken one is an honest
// tool_failed line in the feed, never a dead lesson.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";
import { promisify } from "node:util";
import { parseThemePresetList, type ThemePreset } from "@lth/domain";

const run = promisify(execFile);

export type PluginManifest = {
  name: string;
  version: string;
  description: { ru?: string; en?: string };
  entry: string;
  tool: {
    name: string;
    description: { ru?: string; en?: string };
    parameters: Record<string, unknown>;
  };
  requires: string[];
};

export type Plugin = {
  manifest: PluginManifest;
  dir: string;
  commit: string | null;
};

const NAME_SAFE = /^[A-Za-z0-9._-]+$/;

/** Read one plugin directory; null when it is not a valid plugin. */
export function readPlugin(dir: string): Plugin | null {
  const manifestPath = join(dir, "plugin.json");
  if (!existsSync(manifestPath)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  const plugin = validateManifest(raw, dir);
  if (plugin === null) return null;
  let commit: string | null = null;
  try {
    commit = readFileSync(join(dir, ".lth-commit"), "utf8").trim() || null;
  } catch {
    commit = null;
  }
  return { ...plugin, commit };
}

function validateManifest(raw: unknown, dir: string): { manifest: PluginManifest; dir: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Partial<PluginManifest> & { tool?: Partial<PluginManifest["tool"]> };
  if (typeof m.name !== "string" || !NAME_SAFE.test(m.name)) return null;
  if (typeof m.version !== "string" || typeof m.entry !== "string") return null;
  if (typeof m.tool?.name !== "string" || !/^[a-z][a-z0-9_]{2,40}$/.test(m.tool.name)) return null;
  if (typeof m.tool.description !== "object" || m.tool.description === null) return null;
  if (typeof m.tool.parameters !== "object" || m.tool.parameters === null) return null;
  if (!Array.isArray(m.requires) || !m.requires.every((r) => typeof r === "string")) return null;
  const description = typeof m.description === "object" && m.description !== null ? m.description : {};
  // The entry must live inside the plugin directory — a manifest may not
  // point the host at arbitrary files. Containment is `relative`, not a string
  // prefix: a prefix check written with "/" rejects every plugin on Windows,
  // where resolved paths come back with backslashes and a drive letter.
  const entryPath = resolve(dir, m.entry);
  const inside = relative(resolve(dir), entryPath);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return null;
  if (!existsSync(entryPath)) return null;
  return {
    manifest: {
      name: m.name,
      version: m.version,
      description: { ru: description.ru ?? "", en: description.en ?? "" },
      entry: m.entry,
      tool: {
        name: m.tool.name,
        description: { ru: m.tool.description.ru ?? "", en: m.tool.description.en ?? "" },
        parameters: m.tool.parameters,
      },
      requires: m.requires,
    },
    dir,
  };
}

export function scanPlugins(pluginsDir: string): Plugin[] {
  if (!existsSync(pluginsDir)) return [];
  const plugins: Plugin[] = [];
  for (const name of readdirSync(pluginsDir)) {
    const plugin = readPlugin(join(pluginsDir, name));
    if (plugin !== null) plugins.push(plugin);
  }
  return plugins;
}

/** Clone a plugin repo and pin the commit. An existing directory is not
 * overwritten — reinstall is delete-then-install, an explicit act. */
export async function installPlugin(pluginsDir: string, gitUrl: string): Promise<Plugin> {
  if (!/^(https?:\/\/|file:\/\/)/.test(gitUrl)) throw new Error("разрешены http(s) и file urls");
  const tail = gitUrl.replace(/\/+$/, "").split("/").pop() ?? "plugin";
  const base = tail.replace(/\.git$/, "").replace(/[^A-Za-z0-9._-]/g, "-");
  let target = join(pluginsDir, base);
  let suffix = 2;
  while (existsSync(target)) target = join(pluginsDir, `${base}-${suffix++}`);
  await run("git", ["clone", "--depth", "1", gitUrl, target]);
  const { stdout } = await run("git", ["-C", target, "rev-parse", "HEAD"]);
  const commit = stdout.trim();
  const plugin = readPlugin(target);
  if (plugin === null) {
    rmSync(target, { recursive: true, force: true });
    throw new Error("в репозитории нет валидного plugin.json");
  }
  writeFileSync(join(target, ".lth-commit"), commit);
  return { ...plugin, commit };
}

export function removePlugin(plugin: Plugin): void {
  rmSync(plugin.dir, { recursive: true, force: true });
}

export type PluginContext = { phase: string; aim: string | null; sessionTitle: string };

/** What a plugin may see, cut by its declared capabilities (docs/plugins.md):
 * the manifest asks, the host decides, and nothing undeclared crosses over. */
export function contextFor(requires: readonly string[], ctx: PluginContext): Record<string, unknown> {
  const view: Record<string, unknown> = {};
  if (requires.includes("lesson.read")) {
    view.phase = ctx.phase;
    view.aim = ctx.aim;
    view.sessionTitle = ctx.sessionTitle;
  }
  return view;
}

/** One worker per call: cheap isolation, and a hung plugin dies with its call. */
export function runPluginTool(plugin: Plugin, args: Record<string, unknown>, ctx: Record<string, unknown>, timeoutMs = 5_000): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const done = (result: { ok: boolean; message: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    const timer = setTimeout(() => {
      void worker.terminate();
      done({ ok: false, message: `плагин ${plugin.manifest.name} не ответил за ${timeoutMs} мс` });
    }, timeoutMs);
    let worker: Worker;
    try {
      worker = new Worker(resolve(plugin.dir, plugin.manifest.entry), { workerData: { args, ctx } });
    } catch (error) {
      done({ ok: false, message: `плагин не запустился: ${String(error instanceof Error ? error.message : error)}` });
      return;
    }
    worker.on("message", (message: unknown) => {
      const m = message as { ok?: unknown; message?: unknown };
      if (typeof m?.ok !== "boolean" || typeof m.message !== "string") {
        done({ ok: false, message: `плагин ${plugin.manifest.name} ответил не по формату {ok, message}` });
        return;
      }
      done({ ok: m.ok, message: m.message.slice(0, 2000) });
      void worker.terminate();
    });
    worker.on("error", (error: Error) => done({ ok: false, message: `плагин упал: ${error.message}` }));
    worker.on("exit", (code) => {
      // Silence is not success: a worker that exits without answering would
      // otherwise hang the turn forever.
      done(code === 0 ? { ok: false, message: `плагин ${plugin.manifest.name} завершился без ответа` } : { ok: false, message: `плагин завершился с кодом ${code}` });
    });
  });
}

/** What a plugin contributes besides its tool: theme presets and interface
 * strings. Both are optional files in the plugin directory; both are read
 * with the same suspicion as everything external. Preset names are namespaced
 * so a plugin never overwrites a built-in or another plugin; strings may only
 * live under `plugin.<name>.`, so no plugin rewrites a core screen. */
export type PluginContributions = {
  presets: ThemePreset[];
  strings: { ru: Record<string, string>; en: Record<string, string> };
};

export function pluginContributions(plugin: Plugin): PluginContributions {
  const empty: PluginContributions = { presets: [], strings: { ru: {}, en: {} } };
  let presets: ThemePreset[] = [];
  try {
    const raw: unknown = JSON.parse(readFileSync(join(plugin.dir, "themes.json"), "utf8"));
    const parsed = parseThemePresetList(raw);
    if (parsed !== null) {
      presets = parsed.map((preset) => ({ name: `${plugin.manifest.name}-${preset.name}`, tokens: preset.tokens }));
    }
  } catch {
    /* no themes.json — nothing contributed */
  }
  const strings: PluginContributions["strings"] = { ru: {}, en: {} };
  const prefix = `plugin.${plugin.manifest.name}.`;
  for (const lang of ["ru", "en"] as const) {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(plugin.dir, "strings", `${lang}.json`), "utf8"));
      if (typeof raw === "object" && raw !== null) {
        let kept = 0;
        for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
          if (kept >= 200) break;
          if (!key.startsWith(prefix) || typeof value !== "string" || value.length > 500) continue;
          strings[lang][key] = value;
          kept += 1;
        }
      }
    } catch {
      /* no strings — nothing contributed */
    }
  }
  if (presets.length === 0 && Object.keys(strings.ru).length === 0 && Object.keys(strings.en).length === 0) return empty;
  return { presets, strings };
}
