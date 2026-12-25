<script setup lang="ts">
import { probeMessage } from "./probeMessage";
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  Notice,
  Button,
  CheckBoxField,
  SelectField,
  TextField,
} from "@yochacha/ui";
import {
  cdnSettings,
  saveCdn,
  type CdnSettings,
  type Provider,
} from "@yochacha/api-client";
import { translate as t } from "../../locale";
import { useAction } from "../../shared/useAction";
import {
  readyWorker,
  workerIssue,
  type ProbeResult,
} from "../media/distribution";
defineProps<{ encrypted: boolean }>();
const emit = defineEmits<{ refresh: [] }>();
const { run, busy, error } = useAction();
const state = ref<CdnSettings>(),
  config = computed(() => state.value?.config);
const password = ref(""),
  note = ref(""),
  saved = ref(""),
  results = ref<ProbeResult[]>([]),
  proof = ref<number[]>();
const dirty = computed(() => JSON.stringify(config.value) !== saved.value);
const providerOptions = computed<
  { value: Provider; label: string; disabled?: boolean }[]
>(() => [
  { value: "hmac", label: t("通用 / 自托管 · HMAC-SHA256") },
  { value: "cloudflare", label: "Cloudflare Workers · HMAC-SHA256" },
  { value: "aliyun", label: t("阿里云 CDN · 方式 A") },
  {
    value: "cloudfront",
    label:
      "CloudFront · " + (state.value?.cloudfront_id || t("需部署 RSA 密钥")),
    disabled: !state.value?.cloudfront_id,
  },
  { value: "tencent", label: t("腾讯云 CDN · Type A") },
]);
const siteOptions = computed(() =>
  (state.value?.sites ?? []).map((site) => ({ value: site, label: site })),
);
const blockOptions = [1, 2, 4, 8, 16].map((n) => ({
  value: String(n),
  label: String(n),
}));
function setBlocks(value: string) {
  if (config.value) config.value.blocks = Number(value);
}
const flags = [
  ["images", "图片"],
  ["videos", "视频"],
  ["thumbs", "缩略图与封面"],
  ["fallback", "网络故障时允许主站直连"],
] as const;
const gallery = location.origin;
const insecure = !window.isSecureContext;
function address(value: string) {
  const normalized = value.trim().toLowerCase().replace(/\/$/, "");
  return normalized && !normalized.includes("://")
    ? "https://" + normalized
    : normalized;
}
const browserIssue = workerIssue();
let hideTimer: number | undefined;
function hideSecrets() {
  clearTimeout(hideTimer);
  if (state.value) {
    state.value.origin_key = null;
    state.value.signing_key = null;
  }
}
onUnmounted(hideSecrets);
function show(value: CdnSettings) {
  hideSecrets();
  if (value.origin_key || value.signing_key)
    hideTimer = window.setTimeout(hideSecrets, 120000);
  saved.value = JSON.stringify(value.config);
  state.value = value;
  results.value = [];
  proof.value = undefined;
}
function load() {
  return run(async () => show(await cdnSettings()));
}
onMounted(load);
function save(action: "save" | "toggle" | "origin" | "signing") {
  note.value = "";
  void run(async () => {
    const d = config.value!;
    if (state.value?.editable) {
      d.edge = address(d.edge);
      d.origin = address(d.origin);
      if (
        [d.edge, d.origin].includes(gallery) ||
        d.edge === d.origin ||
        !d.edge ||
        !d.origin
      )
        throw Error("请为主站、加速和回源使用三个不同的域名。");
    }
    const body = {
      config: { ...d, enabled: action === "toggle" ? !d.enabled : d.enabled },
      password: password.value,
      revision: state.value!.revision,
      proof: action === "toggle" && !d.enabled ? proof.value : null,
      rotate_origin: action === "origin",
      rotate_signing: action === "signing",
    };
    password.value = "";
    show(await saveCdn({ body }));
    note.value = "已保存。其他页面刷新后应用新设置。";
    emit("refresh");
  });
}
function test() {
  note.value = "";
  void run(async () => {
    results.value = [];
    proof.value = undefined;
    const worker = await readyWorker(
      state.value?.editable ? state.value.revision : "",
    );
    const channel = new MessageChannel();
    try {
      const reply = await new Promise<{
        results: ProbeResult[];
        proof?: number[];
      }>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("测试超时，请检查回源和边缘设置")),
          60000,
        );
        channel.port1.onmessage = (e) => {
          clearTimeout(timer);
          resolve(e.data);
        };
        worker.postMessage("probe", [channel.port2]);
      });
      if (
        !reply.results?.length ||
        !reply.results.every((r) =>
          ["pass", "warning", "fail"].includes(r.status),
        )
      )
        throw Error("媒体服务启动超时，请刷新页面");
      results.value = reply.results;
      proof.value = reply.proof;
    } finally {
      channel.port1.close();
    }
  });
}
function copy(value: string) {
  note.value = "";
  void run(async () => {
    await navigator.clipboard.writeText(value);
    note.value = "已复制，请妥善保管并及时清空剪贴板。";
  });
}
const managedPort = computed(() => state.value?.managed_port ?? 4380);
const sample = computed(
  () =>
    config.value &&
    [
      "server_name " + config.value.origin.split("//")[1] + ";",
      "location ^~ /media/v1/ {",
      "    access_log off;",
      "    limit_except GET { deny all; }",
      "    proxy_cache off;",
      "    proxy_buffering off;",
      "    gzip off;",
      '    proxy_set_header Referer "";',
      '    proxy_set_header Accept-Encoding "";',
      "    proxy_set_header Host $host;",
      '    proxy_set_header Cookie "";',
      '    proxy_set_header Authorization "";',
      "    proxy_pass http://127.0.0.1:" +
        (state.value?.managed ? managedPort.value : 4381) +
        ";",
      "}",
      "location / {",
      "    return 404;",
      "}",
    ].join("\n"),
);
</script>
<template>
  <section class="stack">
    <div class="row">
      <h3>{{ $t("加密媒体分发") }}</h3>
      <small>{{
        state?.invalid
          ? $t("配置异常，分发暂停")
          : config?.enabled
            ? $t("已开启")
            : state?.configured
              ? $t("已配置，未启用")
              : $t("主站直连")
      }}</small>
    </div>
    <Notice v-if="error && !state" tone="error"
      >{{ $t(error) }}
      <template #action
        ><Button :loading="busy" @click="load">{{
          $t("重试")
        }}</Button></template
      >
    </Notice>
    <p v-if="!encrypted">{{ $t("仅加密媒体库可以开启 CDN。") }}</p>
    <template v-else-if="state && config">
      <Notice
        v-if="state.invalid && (!state.managed || state.available)"
        tone="error"
      >
        {{
          $t(
            "请检查部署密钥、域名许可清单和签名配置。修复后重启，或重新保存有效配置。",
          )
        }}
      </Notice>
      <Notice v-if="browserIssue" tone="warning">{{ $t(browserIssue) }}</Notice>
      <p v-if="!state.available && !state.invalid && !state.managed">
        {{
          $t(
            "服务器尚未启用 CDN 回源。请按部署指南配置密钥、套接字和回源服务。",
          )
        }}
      </p>
      <Notice v-if="!state.available && state.managed" tone="error">
        {{
          $t(
            "请检查数据目录中的 distribution.key 和 distribution.sealed，恢复配套文件后重启。",
          )
        }}
      </Notice>
      <template v-if="state.available">
        <p v-if="!state.editable && new Set(state.sites).size < 2">
          {{ $t("请在 YOCHACHA_CDN_SITES 中分别配置加速地址和回源地址。") }}
        </p>
        <h3>{{ $t("1 · 选择服务与域名") }}</h3>
        <small v-if="state.managed">{{
          $t("已内置回源服务，首次保存时自动生成密钥。")
        }}</small>
        <small v-if="state.editable">{{
          $t(
            "填写两个独立的 HTTPS 域名，不含路径。主站需单独提供 HTTPS。媒体服务商能看到访问时间、IP 和文件大小。",
          )
        }}</small>
        <small v-else>{{
          $t(
            "仅可选择部署时允许的地址。媒体服务商能看到访问时间、IP 和文件大小。主站必须独立提供 HTTPS。",
          )
        }}</small>
        <div class="field">
          <span>{{ $t("服务商") }}</span>
          <SelectField
            :label="$t('服务商')"
            :options="providerOptions"
            v-model="config.provider"
            :disabled="config.enabled"
          />
        </div>
        <small v-if="config.provider === 'cloudflare'">{{
          $t("请先确认套餐允许视频与大文件分发，使用随附的 Worker 脚本。")
        }}</small>
        <div v-if="state.editable" class="domains">
          <label class="field"
            >{{ $t("加速地址")
            }}<input
              v-model.trim="config.edge"
              :disabled="config.enabled"
              inputmode="url"
              autocapitalize="none"
              :spellcheck="false"
              placeholder="cdn.example.com"
          /></label>
          <label class="field"
            >{{ $t("回源地址")
            }}<input
              v-model.trim="config.origin"
              :disabled="config.enabled"
              inputmode="url"
              autocapitalize="none"
              :spellcheck="false"
              placeholder="origin.example.com"
          /></label>
        </div>
        <div v-else class="inline">
          <div class="field">
            <span>{{ $t("加速地址") }}</span>
            <SelectField
              :label="$t('加速地址')"
              :options="siteOptions"
              v-model="config.edge"
              :disabled="config.enabled"
            />
          </div>
          <div class="field">
            <span>{{ $t("回源地址") }}</span>
            <SelectField
              :label="$t('回源地址')"
              :options="siteOptions"
              v-model="config.origin"
              :disabled="config.enabled"
            />
          </div>
        </div>
        <CheckBoxField
          v-for="[key, label] in flags"
          :key="key"
          v-model="config[key]"
          class="choice"
          :label="$t(label)"
        />
        <details>
          <summary>{{ $t("高级设置") }}</summary>
          <div class="stack">
            <TextField
              :disabled="config.enabled"
              v-model="config.header"
              :label="$t('回源头名称（Yochacha- 或 X-CDN- 开头）')"
            />
            <div class="field">
              <span>{{ $t("每片大小（MiB）") }}</span>
              <SelectField
                :label="$t('每片大小（MiB）')"
                :options="blockOptions"
                :model-value="String(config.blocks)"
                @update:model-value="setBlocks"
              />
            </div>
            <label class="field"
              >{{ $t("签名有效期（秒）")
              }}<input
                type="number"
                min="60"
                max="3600"
                :disabled="
                  config.enabled &&
                  ['aliyun', 'tencent'].includes(config.provider)
                "
                v-model.number="config.ttl"
            /></label>
            <label class="field"
              >{{ $t("单路视频并行数")
              }}<input
                type="number"
                min="1"
                max="4"
                v-model.number="config.parallel"
            /></label>
            <label class="field"
              >{{ $t("视频预取窗口（片）")
              }}<input
                type="number"
                min="1"
                max="4"
                v-model.number="config.prefetch"
            /></label>
            <small>{{
              $t(
                "窗口默认含当前片。每路最多预取 8 MiB，16 MiB 规格仅读当前片。浏览器共享最多四路下载。",
              )
            }}</small>
            <label class="field"
              >{{ $t("单片请求超时（秒）")
              }}<input
                type="number"
                min="5"
                max="60"
                v-model.number="config.timeout"
            /></label>
            <label class="field"
              >{{ $t("边缘缓存（天）")
              }}<input
                type="number"
                min="1"
                max="365"
                v-model.number="config.days"
            /></label>
          </div>
        </details>
        <h3>{{ $t("2 · 保存并配置回源") }}</h3>
        <small>{{
          $t(
            "首次保存时生成回源密钥和独立签名密钥（CloudFront 使用部署密钥），仅显示一次，两分钟后隐藏。每次保存、轮换或切换状态前需输入管理员密码。",
          )
        }}</small>
        <p v-if="insecure">
          {{
            $t(
              "当前连接只能预览配置。请在服务器本机通过 127.0.0.1 或使用受信任的 HTTPS 保存密钥并测试。",
            )
          }}
        </p>
        <TextField
          type="password"
          :disabled="insecure"
          autocomplete="current-password"
          v-model="password"
          :label="$t('管理员密码')"
        />
        <div class="inline">
          <Button :disabled="busy || !password" @click="save('save')">{{
            $t("保存配置")
          }}</Button>
          <template v-if="state.configured">
            <Button
              variant="ghost"
              :disabled="busy || !password || dirty"
              @click="save('origin')"
              >{{ $t("轮换回源密钥") }}</Button
            >
            <Button
              variant="ghost"
              :disabled="busy || !password || dirty"
              v-if="!config.enabled && config.provider !== 'cloudfront'"
              @click="save('signing')"
              >{{ $t("轮换签名密钥") }}</Button
            >
          </template>
        </div>
        <Teleport to="#app-notices">
          <Notice v-if="note" tone="success"
            >{{ $t(note) }}
            <template #action
              ><Button @click="note = ''">{{ $t("知道了") }}</Button></template
            ></Notice
          >
          <Notice v-else-if="error" tone="error"
            >{{ $t(error) }}
            <template #action
              ><Button @click="error = ''">{{ $t("知道了") }}</Button></template
            ></Notice
          >
        </Teleport>
        <template v-if="state.configured">
          <div
            v-for="[label, value] in [
              [config.header, state.origin_key],
              ...(config.provider === 'cloudfront'
                ? []
                : [[$t('边缘签名密钥'), state.signing_key]]),
            ]"
            :key="label!"
          >
            <small
              >{{ label }} ·
              {{ value ? $t("仅本次可见") : $t("已配置") }}</small
            >
            <div v-if="value" class="row">
              <code>{{ value }}</code><Button
                variant="ghost"
                @click="copy(value)"
                >{{ $t("复制") }}</Button
              >
            </div>
          </div>
          <Button
            v-if="state.origin_key || state.signing_key"
            variant="ghost"
            @click="hideSecrets"
            >{{ $t("立即隐藏密钥") }}</Button
          >
          <small>{{
            $t(
              "旧回源密钥保留 10 分钟。签名轮换后请在边缘保留旧密钥直到旧凭证到期。",
            )
          }}</small>
          <template v-if="!dirty">
            <h3>{{ $t("3 · 在边缘控制台配置") }}</h3>
            <p>
              {{
                $t(
                  "为 {edge} 配置证书与 DNS。源站和 Host 使用 {origin} 的主机名。",
                  { edge: config.edge, origin: config.origin },
                )
              }}
              {{
                state.managed
                  ? $t("将 HTTPS 443 转发至主服务端口 {port}。", {
                      port: managedPort,
                    })
                  : $t("将 HTTPS 443 转发至本机 4381 端口。")
              }}
              {{ $t("覆盖回源请求头 {header}。", { header: config.header }) }}
            </p>
            <Button v-if="sample" variant="ghost" @click="copy(sample)">{{
              $t("复制 Nginx 回源片段")
            }}</Button>
            <p v-if="['aliyun', 'tencent'].includes(config.provider)">
              {{
                $t(
                  "所有 .bin 文件启用方式 A，参数为 {param}，有效期为 {ttl} 秒（十进制）。",
                  {
                    param: config.provider === "aliyun" ? "auth_key" : "sign",
                    ttl: config.ttl,
                  },
                )
              }}
            </p>
            <p v-else-if="config.provider === 'cloudfront'">
              {{
                $t(
                  "使用受信密钥组，公钥 ID 为 {id}。限制查看器访问，启用自定义策略签名 URL。",
                  { id: state.cloudfront_id ?? "" },
                )
              }}
            </p>
            <p v-else>
              {{
                $t(
                  "使用 deploy/cdn/edge.mjs 校验完整路径、过期时间和随机值。设置 SIGNING_KEY、ORIGIN_KEY、ORIGIN、ORIGIN_HEADER 与 GALLERY。",
                )
              }}
            </p>
            <small>{{
              $t(
                "先验签，再按 /media/v1/ 完整路径共享缓存 {days} 天。关闭压缩、转码和改写。允许 {site} 跨域读取及查看 X-Cache，包括错误响应。",
                { days: config.days, site: gallery },
              )
            }}</small>
          </template>
          <h3>{{ $t("4 · 测试并启用") }}</h3>
          <div class="inline">
            <Button :disabled="busy || dirty || !!browserIssue" @click="test">{{
              $t("测试连接")
            }}</Button>
            <Button
              :disabled="
                busy || dirty || !password || (!config.enabled && !proof)
              "
              @click="save('toggle')"
              >{{ config.enabled ? $t("停用 CDN") : $t("启用 CDN") }}</Button
            >
          </div>
          <Notice tone="success" v-if="proof && !config.enabled">{{
            $t("测试成功，请在两分钟内输入管理员密码并启用。")
          }}</Notice>
          <small v-if="dirty">{{ $t("请先保存更改。") }}</small>
          <Notice
            compact
            v-for="(s, i) in results"
            :key="i"
            :tone="
              s.status === 'pass'
                ? 'success'
                : s.status === 'fail'
                  ? 'error'
                  : 'warning'
            "
            >{{ probeMessage(s) }}</Notice
          >
          <small>{{
            $t(
              "测试仅使用合成图片。请另外核对防火墙、回源日志、Cookie 和真实播放。已发放的文件密钥无法远程收回。",
            )
          }}</small>
        </template>
      </template></template
    >
  </section>
</template>
<style scoped>
.domains {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1rem;
}
.domains label,
.domains input {
  min-width: 0;
  width: 100%;
}
code,
p,
small {
  overflow-wrap: anywhere;
}
.inline {
  flex-wrap: wrap;
}
</style>
