# 接口参考

本文维护当前 HTTP 契约、响应缓存策略及镜像源配置格式。路径与参数以路由和处理函数为准；本专题可独立查阅。

以下 `/api/*` 接口使用 GET。接口按页面功能排列。

### 安装

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/install/catalog` | `arch` | JSON `{ docker: string[], composeVersions: string[] }`：Docker 和 Compose 版本均按降序排列，Compose 合并内置维护清单，首项为最新可用版本（优先 GitHub 302 轻量探测，限流或失败时切换 Homebrew 源并短期缓存，上游均不可用时降级返回已缓存或内置维护清单）；响应缓存 5 分钟 |
| `/api/install/asset` | `arch`、`docker`、`compose`、`kind` | 流式返回官方二进制，支持 `Range` / `Content-Range` / `206` 断点续传透传；`kind` 为 `docker` 或 `compose`；200 缓存 1 天，206/416 为 `no-store` |
| `/api/install/k3s/catalog` | 无 | JSON `{ versions: string[] }`，官方 stable 在首位，包含 latest 和从 stable 往前最多三个次版本范围内的正式通道，去重，缓存 5 分钟 |
| `/api/install/k3s/asset` | 必填 `arch`、`release`、`kind` | `amd64` 或 `arm64`，版本如 `v1.34.1%2Bk3s1`（加号需编码），按版本流式返回 `binary`、`images`、`checksums` 或 `installer`，支持 `Range` 透传；200 缓存 1 天，206/416 为 `no-store` |
| `/api/install/k3s/helm/catalog` | 无 | JSON `{ versions: string[] }`，合并维护的Helm 4 正式历史版本与 `get.helm.sh` 的 Helm 4 最新版标记，去重并按版本降序排列；上游查询失败时返回仍可用的历史版本，缓存 5 分钟 |
| `/api/install/k3s/helm/asset` | 必填 `arch`、`release`、`kind` | `amd64` 或 `arm64`，Helm 4 正式版本如 `v4.1.0`，从 `get.helm.sh` 流式返回 `archive`（Linux tar.gz）或 `checksums`（SHA-256 清单），支持 `Range` 透传；200 缓存 1 天，206/416 为 `no-store` |

Docker 接口的 `arch` 默认 `x86_64`，支持 `x86_64`、`aarch64`、`armhf`、`ppc64le`、`s390x`。除 catalog 外，`docker` 和 `compose` 必填，格式为 `主版本.次版本.补丁版本`。脚本与配置模板通过版本化静态资源发布。

### 配置

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/sources` | 无 | JSON `{ sources: [...] }`：域名、可选显示名、仓库命名规则及示例；浏览器缓存 5 分钟，边缘缓存 1 小时 |

### 拉取

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/platforms` | `image`、`source` | 返回 Registry manifest/index；单架构镜像尽可能附加 `platforms` 字段 |
| `/v2/*` | 可选 `source` | Registry 请求与 blob 流式透传，保留上游状态与响应；普通路径保留完整仓库名，`/v2/r/<host>/*` 明确指定源。旧的 `/v2/dkbst/` 前缀不再指定源 |

镜像元数据接口要求提供 `image`，`source` 默认值为 `auto`。指定源时传入配置中的完整 `host`，例如 `source=mirror.gcr.io`。响应头、下载计划、分享链接及终端命令沿用同一值。未配置的源参数返回 400，不会作为上游地址发起请求。

代理路径使用 `/v2/r/mirror.gcr.io/library/nginx/manifests/latest` 这样的格式。为满足 Docker 仓库路径语法，非默认端口仅在代理路径中用下划线分隔，例如 `registry.example.com:5443` 对应 `/v2/r/registry.example.com_5443/…`。同时提供路径和 `source` 时必须指向同一配置源。

前端与 API 共用 `src/common/image-syntax.js` 解析镜像名和目标架构。

| 输入 | 查询方式 |
| --- | --- |
| `nginx:latest`、`owner/image:tag` | 使用手动选择的源或自动选源。Docker Hub 命名的源为单段仓库补全 `library/`，原生命名的源保留原路径 |
| `ghcr.io/owner/image:tag` 等已配置地址 | 按域名和非默认端口匹配配置，固定使用对应源。该源返回 404 时不再探测其他源。API 显式指定冲突的 `source` 时返回 400 |
| `other.example:5000/owner/image:tag` 等未配置地址 | 去掉地址前缀，按 `owner/image:tag` 在已配置的源中自动查找。不会请求输入的未知主机。后续检查和下载计划可通过 `source` 固定已经命中的源 |

`docker.io` 遵循相同规则。默认配置没有该地址，因此 `docker.io/nginx:latest` 与 `nginx:latest` 按相同顺序自动查询。若显式配置了 `docker.io`，则只查询该源。带点或端口的首段及 `localhost` 识别为仓库地址，普通首段保留为命名空间。自动查询清单时优先探测 `naming: docker-hub` 的源，原生仓库排在其后，同级保留配置顺序。等待 350 毫秒可启动下一批，当前批全部失败时立即继续。前 3 秒内若仍有 Docker Hub 请求未完成，暂存先返回的原生仓库结果。首选源全部失败或优先期结束时即可采用备用结果。自动选源等待响应头最多 6 秒，超时返回 504。`/v2/` 自动透传仍按配置顺序采用首个成功响应。单段仓库跳过要求命名空间的源。客户端断开时仍会中止选中源的传输。

支持 `name@digest` 与 `name:tag@digest`，按摘要查询时仓库路径不含标签。查找同名镜像时保留命名空间、标签及摘要。终端下载计划使用原名称生成归档名与导入标签，`source` 和 `repository` 表示实际命中的源和上游仓库路径。

`/api/platforms` 成功时通过 `X-DockerBoost-Source` 返回实际镜像源的 `host`。存在 Docker Hub 候选源但自动选中了原生仓库时，另带 `X-DockerBoost-Fallback: 1`。响应使用 `Cache-Control: no-store`，页面自行控制架构查询结果的复用时间。

单架构清单的配置读取失败时，`/api/platforms` 返回原始清单，让客户端按需重试配置读取；请求取消仍会终止上游读取。

Registry 只读请求返回成功的完整 sha256 blob（200）时，浏览器缓存策略为 `private, max-age=86400`；上游明确设置 `no-store` 或 `no-cache` 时不覆盖。局部范围响应（206）设置为 `no-store`，避免浏览器 HTTP 缓存与断点续传偏移冲突。其他 Registry 响应沿用上游缓存策略。

分享链接如 `/#download?image=nginx&source=auto&platform=linux/amd64` 由浏览器本地生成，参数存于 URL 片段。`/v2/*` 按 Registry 请求方法透传，不受 API 的 GET 限制；不绕过上游鉴权。

### 下载

| 路径 | 参数 | 返回与用途 |
| --- | --- | --- |
| `/api/inspect` | `image`、`source`、`platform` | JSON：`image`、`layers`、`sizeBytes`、`platform`、`source`；大小为去重后配置与压缩镜像层的总字节数，未知或相同 `digest` 的描述符大小冲突时为 null |
| `/api/download-plan` | `image`、`source`、`platform` | JSON `{ image, repository, source, platform, filename, config, layers }`：镜像显示名、实际仓库、镜像源、解析后的平台和建议归档名，以及配置与各层的 blob 描述信息；不缓存 |

inspect 和 download-plan 的 `image`、`source` 规则同拉取接口；`platform` 默认 `linux/amd64`，也可指定 `linux/arm64/v8` 等平台。未指定变体时优先匹配无变体的平台，再匹配同一操作系统与架构的变体；指定变体时须精确匹配。可确定实际平台时，inspect 和 download-plan 返回包含变体的实际值；无法确定时 inspect 保留请求值，终端下载接口返回错误，避免将未验证的平台写入归档名。

download-plan 要求配置与层的 blob 描述符使用有效的 SHA-256、非负安全整数大小，且相同 digest 的大小一致；清单不满足要求时返回 502，不生成下载计划。

### 通用

| 路径 | 返回与用途 |
| --- | --- |
| `/api/health` | JSON `{ ok, registry, sources }`：健康检查和默认源信息 |

GET 接口使用其他方法返回 405（`Allow: GET`），未知 `/api/*` 返回 JSON 404。错误使用 `{ error: string }`，无效参数、镜像不存在和上游不可用通常分别为 400、404、502/504；安装上游错误标明 Docker、GitHub 或 Helm 等来源。Worker 不在服务端组装安装包或镜像 TAR。

## 镜像源配置

默认镜像源集中在根目录 `config.js` 的 `imageSources`。部署时可通过 `IMAGE_SOURCES` 完整覆盖列表，支持 JSON 类型的数组或包含数组的 JSON 字符串；未设置时使用默认配置，空数组或无效值会报错。每个源仅必填唯一的 `host`。填写小写 ASCII 域名或 IPv4 地址，可附加非默认端口，默认 HTTPS 端口 443 省略。支持 `localhost`，不接受协议、凭据、路径、查询串或片段。Worker 固定通过 HTTPS 访问配置源。`auto` 保留给自动选源。

可选字段包括显示名 `label`（省略时显示域名）、仓库命名规则 `naming`（默认 `native`，Docker Hub 镜像源设为 `docker-hub`）、`requiresNamespace`（默认 `false`，设为 `true` 时要求 `owner/image`）和输入示例 `example`。默认配置只有 `mirror.gcr.io` 使用 Docker Hub 命名。覆盖配置时需显式指定该规则。前端从 `/api/sources` 读取这些字段。

配置值示例：

```json
[
  {
    "host": "registry.example.com",
    "naming": "docker-hub",
    "example": "nginx:latest"
  },
  { "host": "native.example.com:5443" }
]
```

升级时请将自定义 `IMAGE_SOURCES` 改为上述格式，重新生成引用旧源 ID 的链接和命令。
