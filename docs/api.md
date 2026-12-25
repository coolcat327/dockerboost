# 接口参考

本文维护当前 HTTP 契约、响应缓存策略及镜像源配置格式。路径与参数以路由和处理函数为准；本专题可独立查阅。

以下 `/api/*` 有效接口使用 GET；`/api/save` 为停用接口，始终返回 410。接口按页面功能排列。

### 安装

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/install/catalog` | `arch` | JSON `{ docker: string[], compose: string, composeVersions: string[] }`：Docker 版本列表、Compose 最新正式版及合并内置维护清单后的降序版本列表（优先 GitHub 302 轻量探测，限流或失败时切换 Homebrew 源并短期缓存，上游均不可用时降级返回已缓存或内置维护清单）；响应缓存 5 分钟 |
| `/api/install/asset` | `arch`、`docker`、`compose`、`kind` | 流式返回官方二进制，支持 `Range` / `Content-Range` / `206` 断点续传透传；`kind` 为 `docker` 或 `compose`；200 缓存 1 天，206/416 为 `no-store` |
| `/api/install/k3s/catalog` | 无 | JSON `{ versions: string[] }`，官方 stable 在首位，包含 latest 和从 stable 往前最多三个次版本范围内的正式通道，去重，缓存 5 分钟 |
| `/api/install/k3s/asset` | 必填 `arch`、`release`、`kind` | `amd64` 或 `arm64`，版本如 `v1.34.1%2Bk3s1`（加号需编码），按版本流式返回 `binary`、`images`、`checksums` 或 `installer`，支持 `Range` 透传；200 缓存 1 天，206/416 为 `no-store` |
| `/api/install/k3s/helm/catalog` | 无 | JSON `{ versions: string[] }`，合并维护的Helm 4 正式历史版本与 `get.helm.sh` 的 Helm 4 最新版标记，去重并按版本降序排列；上游查询失败时返回仍可用的历史版本，缓存 5 分钟 |
| `/api/install/k3s/helm/asset` | 必填 `arch`、`release`、`kind` | `amd64` 或 `arm64`，Helm 4 正式版本如 `v4.1.0`，从 `get.helm.sh` 流式返回 `archive`（Linux tar.gz）或 `checksums`（SHA-256 清单），支持 `Range` 透传；200 缓存 1 天，206/416 为 `no-store` |

Docker 接口的 `arch` 默认 `x86_64`，支持 `x86_64`、`aarch64`、`armhf`、`ppc64le`、`s390x`。除 catalog 外，`docker` 和 `compose` 必填，格式为 `主版本.次版本.补丁版本`。脚本与配置模板通过版本化静态资源发布。

### 配置

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/sources` | 无 | JSON `{ sources: [...] }`：源 ID、名称、域名、仓库命名规则及示例；浏览器缓存 5 分钟，边缘缓存 1 小时 |

### 拉取

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/platforms` | `image`、`source` | 返回 Registry manifest/index；单架构镜像尽可能附加 `platforms` 字段 |
| `/api/share` | `tab`、`image`、`source`、`platform` | JSON `{ url }`：本站分享链接；`tab` 为 `pull` 或 `download`，参数均必填，`platform` 可为空 |
| `/v2/*` | 可选 `source` | Registry 请求与 blob 流式透传，保留上游状态与响应；普通路径保留完整仓库名，`/v2/r/<source-id>/*` 明确指定源。旧的 `/v2/dkbst/` 前缀不再指定源 |

`image` 必填，可用 `nginx:latest`、`owner/image:tag` 或已配置源的域名引用（如 `ghcr.io/owner/image:tag`）。带域名的引用固定对应源，不可与其他 `source` 混用；`docker.io/...` 固定 `mirror-gcr`。元数据接口的 `source` 默认 `auto`，并发选择首个成功源；Docker Hub 简写补全 `library/`，其他源保留原生路径。路径中的源与查询参数必须一致。

支持 `name@digest` 与 `name:tag@digest`；后一种形式按摘要查询，仓库路径不包含标签。
终端下载接口保留用户显式输入的已配置镜像源域名和标签，用于归档名称与导入标签；Registry 请求仍使用该源对应的仓库路径。

单架构清单的配置读取失败时，`/api/platforms` 返回原始清单，让客户端按需重试配置读取；请求取消仍会终止上游读取。

Registry 只读请求返回成功的完整 sha256 blob（200）时，浏览器缓存策略为 `private, max-age=86400`；上游明确设置 `no-store` 或 `no-cache` 时不覆盖。局部范围响应（206）设置为 `no-store`，避免浏览器 HTTP 缓存与断点续传偏移冲突。其他 Registry 响应沿用上游缓存策略。

分享链接如 `/#download?image=nginx&source=auto&platform=linux/amd64`，参数存于 URL 片段，不保存到服务端。`/v2/*` 按 Registry 请求方法透传，不受 API 的 GET 限制；不绕过上游鉴权。

### 下载

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/inspect` | `image`、`source`、`platform` | JSON：`image`、`layers`、`sizeBytes`、`platform`、`source`；大小为去重后配置与压缩镜像层的总字节数，未知或相同 `digest` 的描述符大小冲突时为 null |
| `/api/download-plan` | `image`、`source`、`platform` | JSON `{ image, repository, source, platform, filename, config, layers }`：镜像显示名、实际仓库、镜像源、解析后的平台和建议归档名，以及配置与各层的 blob 描述信息；不缓存 |
| `/api/download-script` | `image`、`source`、`platform` | 兼容旧命令的镜像终端下载脚本，返回纯文本；不缓存 |
| `/api/save` | 无 | 已停用，返回 410；使用浏览器或终端下载 |

inspect、download-plan 和 download-script 的 `image`、`source` 规则同拉取接口；`platform` 默认 `linux/amd64`，也可指定 `linux/arm64/v8` 等平台。未指定变体时优先匹配无变体的平台，再匹配同一操作系统与架构的变体；指定变体时须精确匹配。可确定实际平台时，inspect 和 download-plan 返回包含变体的实际值；无法确定时 inspect 保留请求值，终端下载接口返回错误，避免将未验证的平台写入归档名。

download-plan 和 download-script 要求配置与层的 blob 描述符使用有效的 SHA-256、非负安全整数大小，且相同 digest 的大小一致；清单不满足要求时返回 502，不生成下载计划或脚本。

### 通用

| 路径 | 返回与用途 |
| --- | --- |
| `/api/health` | JSON `{ ok, registry, sources }`：健康检查和默认源信息 |

GET 接口使用其他方法返回 405（`Allow: GET`），未知 `/api/*` 返回 JSON 404。错误使用 `{ error: string }`，无效参数、镜像不存在和上游不可用通常分别为 400、404、502/504；安装上游错误标明 Docker、GitHub 或 Helm 等来源。Worker 不在服务端组装安装包或镜像 TAR。

## 镜像源配置

默认镜像源集中在根目录 `config.js` 的 `imageSources`。部署时可通过 `IMAGE_SOURCES` 完整覆盖列表，支持 JSON 类型的数组或包含数组的 JSON 字符串；未设置时使用默认配置，空数组或无效值会报错。每个源包含 `id`、`label` 和 HTTPS `url`，并可设置 `naming`（`docker-hub` 或 `native`）、`requiresNamespace`（是否要求 `owner/image`）及 `example`（输入框示例）。这些规则由 `/api/sources` 提供给前端，Worker 也按 `naming` 解析仓库路径。未设置时，`mirror-gcr` 使用 Docker Hub 命名，其余源使用原生路径，`requiresNamespace` 默认为 `false`。默认包含 `mirror.gcr.io`、`ghcr.io`、`quay.io`、`registry.k8s.io`、`registry.gitlab.com`、`mcr.microsoft.com` 与 `public.ecr.aws`。新增镜像源只需更新默认配置或覆盖变量，无需改 Worker 路由或前端源 ID 列表。`UPSTREAM_REGISTRY` 已移除，避免与源列表产生两个默认上游。

配置值示例：

```json
[
  {
    "id": "my-mirror",
    "label": "My Mirror",
    "url": "https://registry.example.com",
    "naming": "docker-hub",
    "requiresNamespace": false,
    "example": "nginx:latest"
  }
]
```

覆盖列表不会与默认源合并，前端通过 `/api/sources` 获取实际生效的名称与规则。
