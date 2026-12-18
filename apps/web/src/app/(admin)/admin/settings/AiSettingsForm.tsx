"use client";

import { useState } from "react";
import { Button, CreamCard, Input, Label } from "@brandai/ui";

interface MaskedProvider {
  provider: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  apiKeySet: boolean;
  envKeyPresent: boolean;
}
interface MaskedStorage {
  endpoint: string;
  region: string;
  bucket: string;
  publicUrl: string;
  forcePathStyle: boolean;
  secretKeyMasked: string;
  secretKeySet: boolean;
  envSecretPresent: boolean;
}
interface Masked {
  image: MaskedProvider;
  vlm: MaskedProvider;
  layer: MaskedProvider;
  storage: MaskedStorage;
  /** V0.0.13 — 图像系统提示词（非密，直接读写） */
  imageSystemPrompt: string;
}

type Kind = "image" | "vlm" | "layer";

/**
 * 自检的一行。三态:绿(测过、通了)/ 红(测过、不通)/ 没测过。
 *
 * `unverified` 不能被折进 `ok`——管理员就是靠这一行判断"这个上游能不能用",
 * 把「没测过」画成绿勾等于替他下了一个没有依据的结论。
 */
interface DiagLine {
  ok: boolean;
  detail: string;
  unverified?: boolean;
}

const KIND_LABEL: Record<Kind, string> = {
  image: "出图",
  vlm: "视觉",
  layer: "图层分解",
};

/**
 * 每一类上游的**占位示例**。留空时后端各自有默认值，占位符只是告诉管理员
 * 「这一栏该长什么样」——所以必须按类给，不能三类共用一个。
 *
 * 2026-08-25 真机截图抓到:图层分解那一栏的 Model 占位符显示 `gpt-4o`（一个聊天
 * 模型），照着填必然打不通 fal。占位符是给人抄的，抄错方向比留空更糟。
 */
const KIND_PLACEHOLDER: Record<Kind, { provider: string; model: string }> = {
  image: { provider: "openai", model: "gpt-image-2.6-sunburst" },
  vlm: { provider: "openai", model: "gpt-6-luna" },
  layer: { provider: "fal", model: "fal-ai/qwen-image-layered" },
};

const LABELS: Record<Kind, { title: string; hint: string }> = {
  image: {
    title: "出图 (Image)",
    hint: "默认 gpt-image-2.6-sunburst；快速迭代可选 gpt-image-2.6-flare。provider=openai，沿用现有密钥。",
  },
  vlm: {
    title: "视觉理解 (VLM)",
    hint: "用于识别、合规和抓站。直连 OpenAI 时可填 gpt-6-luna，应用会关闭推理。",
  },
  layer: {
    title: "图层分解 (AI 分层)",
    hint:
      "把一张图拆成多张可独立编辑的 RGBA 图层。目前上游只有 fal:provider=fal、" +
      "baseUrl 留空即用 fal-ai/qwen-image-layered。不配密钥则回落 mock(功能照跑,产物是确定性色块)。",
  },
};

export function AiSettingsForm({ initial, solVisionModels }: { initial: Masked; solVisionModels?:readonly string[] }) {
  // Prefill the provider so it's never left blank — a blank provider with a key
  // silently falls back to the mock provider (no real calls, no error).
  const [initialView] = useState<Masked>(() => ({
    image: { ...initial.image, provider: initial.image.provider || "openai" },
    vlm: { ...initial.vlm, provider: initial.vlm.provider || "openai" },
    // 分层只有一家上游,配了密钥却让用户去猜 provider 名字属于"系统本来就知道
    // 却摆个空框"——直接预填 fal。
    layer: { ...initial.layer, provider: initial.layer.provider || "fal" },
    storage: { ...initial.storage },
    imageSystemPrompt: initial.imageSystemPrompt ?? "",
  }));
  // 服务端那一份的「屏幕表示」。判脏只靠它与 data 的差,不靠给每个 setter 手动
  // 打脏标记——那种写法漏一个 setter 就静默失真。基线取预填之后的值,否则页面一
  // 打开就是脏的(预填本身不是用户的改动)。
  const [saved, setSaved] = useState<Masked>(initialView);
  const [data, setData] = useState<Masked>(initialView);
  // New keys typed by the admin; empty = leave the stored key unchanged.
  const [keys, setKeys] = useState<Record<Kind, string>>({
    image: "",
    vlm: "",
    layer: "",
  });
  // New storage secret key typed by the admin; empty = leave stored unchanged.
  const [storageSecret, setStorageSecret] = useState("");
  // Storage access key id. Not part of the masked view (write-only here); empty
  // string clears it on save (falls back to S3_ACCESS_KEY env).
  const [storageAccessKey, setStorageAccessKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // 测试连接 self-check state.
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    image: DiagLine;
    vlm: DiagLine;
    layer: DiagLine;
    storage: DiagLine;
  } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  function field(kind: Kind, key: keyof MaskedProvider, value: string) {
    setData((d) => ({ ...d, [kind]: { ...d[kind], [key]: value } }));
  }

  function storageField<K extends keyof MaskedStorage>(
    key: K,
    value: MaskedStorage[K],
  ) {
    setData((d) => ({ ...d, storage: { ...d.storage, [key]: value } }));
  }

  async function save(opts?: {
    clearKey?: Kind;
    clearStorageSecret?: boolean;
    clearAccessKey?: boolean;
  }): Promise<boolean> {
    // Confirm before overwriting an already-stored API key — guards against a
    // browser/password-manager autofill silently replacing a working key. The
    // dedicated "清除已存密钥" path (which passes clearKey) is NOT gated.
    if (!opts?.clearKey) {
      for (const kind of ["image", "vlm", "layer"] as Kind[]) {
        if (keys[kind] && data[kind].apiKeySet) {
          const ok = window.confirm(
            `你正在替换已配置的「${KIND_LABEL[kind]}」密钥,确认覆盖?`,
          );
          if (!ok) return false;
        }
      }
    }
    setSaving(true);
    setMsg(null);
    const body: {
      image: Record<string, string | null>;
      vlm: Record<string, string | null>;
      layer: Record<string, string | null>;
      storage: Record<string, string | boolean | null>;
      imageSystemPrompt: string;
    } = {
      image: pack("image"),
      vlm: pack("vlm"),
      layer: pack("layer"),
      storage: packStorage(),
      // 非密字段：总是随保存提交（"" = 清空，回退 env/无提示词）。
      imageSystemPrompt: data.imageSystemPrompt,
    };
    if (opts?.clearKey) body[opts.clearKey].apiKey = "";
    if (opts?.clearStorageSecret) body.storage.secretKey = "";
    if (opts?.clearAccessKey) body.storage.accessKey = "";
    try {
      const res = await fetch("/api/admin/settings/ai", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e?.error ?? `保存失败 (${res.status})`);
      }
      const fresh = (await res.json()) as Masked;
      setData(fresh);
      setSaved(fresh);
      setKeys({ image: "", vlm: "", layer: "" });
      setStorageSecret("");
      setStorageAccessKey("");
      setMsg({ ok: true, text: "已保存,即时生效。" });
      return true;
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "保存失败" });
      return false;
    } finally {
      setSaving(false);
    }
  }

  /**
   * 表单里有没有「敲了但还没保存」的东西。
   *
   * 2026-08-25 用户实测踩到:在图层分解那栏粘好 fal 密钥、直接点「测试连接」,
   * 自检回「mock(无 key,占位模式)」——因为自检读的是**库里已保存**的配置,看不见
   * 框里的字。按钮就摆在保存旁边却测的是另一份状态,这是最小惊讶问题,不是用户
   * 操作错。所以有未保存改动时按钮改成「保存并测试」,先落库再自检。
   */
  const dirty =
    JSON.stringify(data) !== JSON.stringify(saved) ||
    !!keys.image ||
    !!keys.vlm ||
    !!keys.layer ||
    !!storageSecret ||
    !!storageAccessKey;

  async function saveAndTest() {
    if (dirty && !(await save())) return;
    await runTest();
  }

  function pack(kind: Kind): Record<string, string | null> {
    const p = data[kind];
    const out: Record<string, string | null> = {
      provider: p.provider,
      baseUrl: p.baseUrl,
      model: p.model,
    };
    // Only send a new key when the admin actually typed one (empty = unchanged).
    if (keys[kind]) out.apiKey = keys[kind];
    return out;
  }

  function packStorage(): Record<string, string | boolean | null> {
    const s = data.storage;
    const out: Record<string, string | boolean | null> = {
      endpoint: s.endpoint,
      region: s.region,
      bucket: s.bucket,
      publicUrl: s.publicUrl,
      forcePathStyle: s.forcePathStyle,
    };
    // Only send a new secret / access key when the admin actually typed one.
    if (storageSecret) out.secretKey = storageSecret;
    if (storageAccessKey) out.accessKey = storageAccessKey;
    return out;
  }

  async function runTest() {
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      const res = await fetch("/api/admin/settings/ai/test", {
        method: "POST",
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e?.error ?? `测试失败 (${res.status})`);
      }
      setTestResult(await res.json());
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "测试失败");
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-5">
      {(["image", "vlm", "layer"] as Kind[]).map((kind) => {
        const p = data[kind];
        return (
          <CreamCard key={kind}>
            <h2 className="font-serif text-lg text-foreground">{LABELS[kind].title}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{LABELS[kind].hint}</p>
            {kind==="vlm" && solVisionModels && (
              <div className="mt-2 break-words text-xs leading-5 text-muted-foreground">
                <p>Sol 审稿与工作台共用这里保存的视觉设置。允许的型号为 {solVisionModels.join("、")}。</p>
                <p>审稿前会核对网关目录。型号缺失或目录不可用时，Sol 会停止发图。列出型号仍需验证实际看图权限。</p>
                {!solVisionModels.includes(p.model.trim()) &&
                  <p role="status" className="font-medium text-amber-700">当前填写的型号未获 Sol 授权，保存后 Sol 无法审稿。</p>}
              </div>
            )}
            <div className="mt-4 grid gap-3">
              <div>
                <Label>Provider</Label>
                <Input
                  value={p.provider}
                  placeholder={KIND_PLACEHOLDER[kind].provider}
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  onChange={(e) => field(kind, "provider", e.target.value)}
                />
              </div>
              <div>
                <Label>Base URL(可选,网关时填)</Label>
                <Input
                  value={p.baseUrl}
                  placeholder="留空使用官方端点"
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  onChange={(e) => field(kind, "baseUrl", e.target.value)}
                />
              </div>
              <div>
                <Label>Model</Label>
                <Input
                  value={p.model}
                  placeholder={(kind==="vlm" && solVisionModels?.[0]) || KIND_PLACEHOLDER[kind].model}
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  onChange={(e) => field(kind, "model", e.target.value)}
                />
              </div>
              <div>
                <Label>API Key</Label>
                <Input
                  type="password"
                  value={keys[kind]}
                  // Stop the browser/password manager from auto-filling this
                  // (a saved login password silently overwriting the API key
                  // here is a real cause of upstream 401s).
                  autoComplete="new-password"
                  data-1p-ignore
                  data-lpignore="true"
                  placeholder={
                    p.apiKeySet
                      ? `已配置 ${p.apiKeyMasked} — 留空不修改`
                      : p.envKeyPresent
                        ? "环境变量已提供 — 留空沿用"
                        : "未配置 — 粘贴密钥"
                  }
                  onChange={(e) => setKeys((k) => ({ ...k, [kind]: e.target.value }))}
                />
                {p.apiKeySet && (
                  <button
                    type="button"
                    className="mt-1 text-xs text-muted-foreground underline"
                    onClick={() => save({ clearKey: kind })}
                    disabled={saving}
                  >
                    清除已存密钥
                  </button>
                )}
              </div>
            </div>
          </CreamCard>
        );
      })}

      <CreamCard>
        <h2 className="font-serif text-lg text-foreground">图像系统提示词</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          每次出图（含工作台对话面板的图生图/多图生图）都会把这段提示词置于最终
          prompt 首部，用于统一品牌基调/风格约束。留空则不注入。
        </p>
        <div className="mt-4">
          <Label>系统提示词（≤4000 字）</Label>
          <textarea
            value={data.imageSystemPrompt}
            maxLength={4000}
            rows={4}
            placeholder="例：品牌基调——极简、克制，主色 violet #7C5CFF；画面留白充足，不出现竞品元素。"
            className="mt-1 w-full rounded-2xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary/40 focus:shadow-[0_0_0_4px_rgba(124,92,255,0.08)]"
            onChange={(e) =>
              setData((d) => ({ ...d, imageSystemPrompt: e.target.value }))
            }
          />
        </div>
      </CreamCard>

      <CreamCard>
        <h2 className="font-serif text-lg text-foreground">
          存储 (Storage / 生成图上传)
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          S3 兼容,腾讯 COS / Cloudflare R2 均可。留空时生成图以 data URL 内联(临时,占库);填好后生成图自动上传到你的桶,存公网 URL。
        </p>
        <div className="mt-4 grid gap-3">
          <div>
            <Label>Endpoint</Label>
            <Input
              value={data.storage.endpoint}
              placeholder="https://cos.ap-guangzhou.myqcloud.com"
              onChange={(e) => storageField("endpoint", e.target.value)}
            />
          </div>
          <div>
            <Label>Region</Label>
            <Input
              value={data.storage.region}
              placeholder="us-east-1"
              onChange={(e) => storageField("region", e.target.value)}
            />
          </div>
          <div>
            <Label>Bucket</Label>
            <Input
              value={data.storage.bucket}
              placeholder="brandai"
              onChange={(e) => storageField("bucket", e.target.value)}
            />
          </div>
          <div>
            <Label>Public URL(对外访问基址)</Label>
            <Input
              value={data.storage.publicUrl}
              placeholder="https://bucket.cos.ap-guangzhou.myqcloud.com"
              onChange={(e) => storageField("publicUrl", e.target.value)}
            />
          </div>
          <div>
            <Label>Force Path Style(true/false)</Label>
            <Input
              value={data.storage.forcePathStyle ? "true" : "false"}
              placeholder="R2 / MinIO 用 true;COS 等虚拟主机式用 false"
              onChange={(e) =>
                storageField("forcePathStyle", e.target.value === "true")
              }
            />
          </div>
          <div>
            <Label>Access Key ID</Label>
            <Input
              value={storageAccessKey}
              placeholder="留空不修改 / 回退环境变量"
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              onChange={(e) => setStorageAccessKey(e.target.value)}
            />
            <button
              type="button"
              className="mt-1 text-xs text-muted-foreground underline"
              onClick={() => save({ clearAccessKey: true })}
              disabled={saving}
            >
              清除已存 Access Key(若被浏览器误填成邮箱,点这清掉)
            </button>
          </div>
          <div>
            <Label>Secret Key</Label>
            <Input
              type="password"
              value={storageSecret}
              autoComplete="new-password"
              data-1p-ignore
              data-lpignore="true"
              placeholder={
                data.storage.secretKeySet
                  ? `已配置 ${data.storage.secretKeyMasked} — 留空不修改`
                  : data.storage.envSecretPresent
                    ? "环境变量已提供 — 留空沿用"
                    : "未配置 — 粘贴密钥"
              }
              onChange={(e) => setStorageSecret(e.target.value)}
            />
            {data.storage.secretKeySet && (
              <button
                type="button"
                className="mt-1 text-xs text-muted-foreground underline"
                onClick={() => save({ clearStorageSecret: true })}
                disabled={saving}
              >
                清除已存密钥
              </button>
            )}
          </div>
        </div>
      </CreamCard>

      {msg && (
        <p className={`text-sm ${msg.ok ? "text-success" : "text-destructive"}`}>
          {msg.text}
        </p>
      )}

      {(testResult || testError) && (
        <CreamCard>
          <h2 className="font-serif text-lg text-foreground">连接自检结果</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            自检读的是<strong className="font-medium">已保存</strong>
            的配置。框里改了还没保存时,下面的按钮会变成「保存并测试」,先落库再测。
          </p>
          {testError ? (
            <p className="mt-2 text-sm text-destructive">{testError}</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {(
                [
                  ["出图", testResult!.image],
                  ["视觉", testResult!.vlm],
                  ["图层分解", testResult!.layer],
                  ["存储", testResult!.storage],
                ] as const
              ).map(([label, r]) => (
                <li key={label} className="text-sm">
                  <span
                    className={
                      r.unverified
                        ? "text-muted-foreground"
                        : r.ok
                          ? "text-success"
                          : "text-destructive"
                    }
                  >
                    {r.unverified ? "—" : r.ok ? "✅" : "❌"} {label}
                    {r.unverified ? "（未验证）" : ""}
                  </span>
                  <span className="ml-2 font-mono text-xs text-muted-foreground break-all">
                    {r.detail}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CreamCard>
      )}

      <div className="flex gap-3">
        <Button onClick={() => save()} disabled={saving}>
          {saving ? "保存中…" : "保存"}
        </Button>
        <Button
          variant="outline"
          onClick={() => void saveAndTest()}
          disabled={testing || saving}
        >
          {testing
            ? "测试中…"
            : saving
              ? "保存中…"
              : dirty
                ? "保存并测试"
                : "测试连接"}
        </Button>
      </div>
    </div>
  );
}
