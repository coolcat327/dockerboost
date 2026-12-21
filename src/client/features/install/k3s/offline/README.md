# K3s 通用离线包

## 准备一次，分发同一份包

在联网端的 DockerBoost 安装页选 K3s、架构和版本，填写节点清单及集群参数后下载一次。浏览器从同一官方发行版获取二进制、离线镜像、校验清单和官方脚本，核对二进制与镜像的 SHA-256。release/VERSION 记录发行标签和架构。不要混用不同版本、架构或多次下载的包。

所有节点使用相同架构的全新 systemd Linux，准备 Bash、iproute2、OpenSSL、GNU coreutils（含 date、install、sha256sum）、awk、grep、sed 及常见系统命令。离线重打包还需 tar。无需 Docker、Python 或 rsync。启用 SELinux 时提前离线安装 k3s-selinux 及依赖。请先按官方要求准备内核、cgroup、时间同步、唯一节点地址和内网连通性。节点可访问 Server TCP 6443，Server 之间开放 TCP 2379/2380，节点间按需开放 TCP 10250、默认 VXLAN UDP 8472（仅可信内网）。预留足够空间容纳镜像、解压层、卷和快照。数据目录和 /etc/rancher/k3s 必须是空目录或尚未创建，路径不得包含符号链接。请使用专用目录，勿混放其他数据。脚本不调整防火墙、不配置 VIP、不安装系统依赖。业务镜像另行离线准备。

在各机私有空目录用 tar -xf 包名.tar 解包，进入 k3s-offline/，执行 sha256sum -c SHA256SUMS。该清单用于检测损坏，不是签名，请仅使用可信包。两份可编辑配置不在清单内。

## 先统一配置

- cluster.conf 按注释修改，使用 KEY=value，不加引号。K3S_TOKEN 由浏览器随机生成，所有 Server 和 Agent 共用。可在分发前统一替换为高强度随机值。令牌有集群管理权限，务必限制包、目录及副本的访问，chmod 600 cluster.conf，安全备份令牌和 etcd 快照。不要输出配置全文或将包上传到公开地址。首次加入使用短令牌，请在可信内网执行。
- nodes.conf 每行写名称或编号模板|IPv4 地址或范围|角色。保持一个 server-init，其余为 server 或 agent。Server 默认参与调度，使用内置 etcd 和 containerd。建议至少三台奇数个 Server。
- K3S_ENDPOINT 留空时使用 server-init 的 IP。生产环境建议指定预先配置好的高可用 VIP，连接 6443 并转发到可用 Server。默认单 IP 不能提供接入地址故障转移。Pod 和 Service 网段不能与主机网络重叠。建群后请保持集群参数一致。

## 名称分组与 IP 段

网页默认使用 server 和 agent 两个名称分组，server-init 与 server 共用 server 编号。分组只决定主机名中的名称部分，不设置 Kubernetes 标签或改变节点角色。以下清单包括 3 台 Server、100 台普通 Agent 和 4 台 GPU Agent。

```text
k3s-server-001|192.168.10.11|server-init
k3s-server-{002}|192.168.10.12-13|server
k3s-agent-{001}|192.168.10.21-120|agent
k3s-gpu-{001}|192.168.20.11-192.168.20.13,192.168.20.17|agent
```

- server-init 必须是单个地址。其余角色可用单个地址、闭区间或英文逗号组合，不要在字段内加入空格。简写只替换最后一段，完整起止地址支持跨网段，范围内所有地址都会纳入，请自行避开保留地址。
- 每行从花括号内的十进制数开始，按输入顺序连续编号。默认至少三位，999 之后为 1000。单 IP 仍支持原来的固定名称。多地址必须提供一个编号模板。单份清单上限 65536 个地址。
- 不要在已有范围中间插入节点，否则后续名称会变化。扩容建议追加新行，例如 k3s-agent-{101}|192.168.30.21-70|agent。重新打包保留紧凑格式。
- 节点名和 IP 必须全局唯一，IP 不得落在 Pod 或 Service 网段内。以下命令在离线包目录中执行，无需 sudo。

```bash
bash scripts/nodes.sh check      # 校验配置
bash scripts/nodes.sh summary    # 统计角色数量
bash scripts/nodes.sh list       # 按编号列出节点
bash scripts/nodes.sh detect     # 显示本机匹配项，仅唯一匹配时成功
bash scripts/nodes.sh expand > nodes-expanded.conf
```

## 安装顺序

先在 server-init 执行，确认 Ready 后逐台安装其余 Server，最后安装 Agent。每台只选一个入口。

```bash
sudo bash install.sh
# 或限定角色
sudo bash scripts/server-install.sh
sudo bash scripts/agent-install.sh
```

星号标记本机地址。超过 20 台时默认只显示本机匹配项。输入 L 查看全部，S 搜索名称或 IP，Q 退出。仅唯一匹配支持直接回车。多匹配需手选本机编号，无匹配请修正清单或主机网络。核对摘要后输入 y。自动化可加 --yes，仅允许唯一匹配。安装时将镜像放入数据目录下 agent/images，配置写入 /etc/rancher/k3s/config.yaml（含令牌，权限 600）。release/install-official.sh 为原版官方脚本，由入口跳过联网下载后调用，不要单独运行。

## 可选同步 Linux 主机名

默认节点名为 k3s-server-001、k3s-server-002、k3s-server-003 和 k3s-agent-001。可在安装前通过 nodes.conf 自定义。交互安装成功后，核对当前主机名与目标节点名，输入 y 同步，直接回车保留原主机名。安装使用 --yes 时跳过修改。

也可在已安装的节点上从离线包目录单独运行：

```bash
sudo bash scripts/set-hostname.sh
```

脚本核对本机安装记录和 K3s 配置，使用 hostnamectl 修改当前及持久主机名，不读取后来编辑的节点清单。它不会重命名 Kubernetes 节点，也不会修改 /etc/hosts 或 DNS。重新登录后，显示主机名的终端提示符将使用新名称。若其他服务依赖旧名称，请先确认影响。卸载 K3s 不会还原主机名。

## 验证与排查

```bash
sudo systemctl status k3s             # Agent 改为 k3s-agent
sudo journalctl -u k3s -n 100         # Agent 同上
sudo k3s kubectl get nodes -o wide    # 在 Server 上执行
sudo k3s kubectl get pods -A
sudo k3s etcd-snapshot ls
```

脚本检查服务、本节点 Ready 和 kubelet 叶证书，Server 还检查 API 证书。CERT_DAYS 默认 3650，首次启动前写入 /etc/default/k3s 或 /etc/default/k3s-agent 的 CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS。此变量不是官方稳定接口，可能被忽略。实际期限以 openssl x509 -in 证书路径 -noout -dates 为准，警告时请按实际到期时间规划续期，同时关注 CA 到期时间。

已存在安装或残留配置时脚本拒绝覆盖。启动后验证失败先看日志，镜像导入可能需要较长时间。不要盲目清除数据或重复初始化。

## 离线打包管理

在联网端下载一次，内网即可用同一版本和架构的 K3s 资源为多套集群打包。进入解包目录后运行以下命令，无需 sudo。打包需要目录可写，并预留至少一份新 TAR 的空间。

```bash
cd k3s-offline
bash package.sh
```

### 目录与选择规则

```text
k3s-offline/
├── README.md
├── install.sh                    自动识别角色安装
├── uninstall.sh                  本机卸载
├── package.sh                    交互式打包管理
├── cluster.conf                  当前集群参数，含令牌
├── nodes.conf                    当前集群节点清单
├── SHA256SUMS                    整包校验清单
├── scripts/
│   ├── common.sh                 公共函数，由入口加载
│   ├── server-install.sh         仅安装 Server
│   ├── agent-install.sh          仅安装 Agent
│   ├── nodes.sh                  节点清单工具
│   └── set-hostname.sh           同步 Linux 主机名
├── templates/
│   ├── cluster.conf.example      K3S_TOKEN 必须留空
│   └── nodes.conf.example
├── release/                      同一版本、架构的官方发行资源
│   ├── VERSION
│   ├── install-official.sh
│   ├── k3s-arm64
│   ├── k3s-airgap-images-arm64.tar.zst
│   └── sha256sum-arm64.txt
└── dist-info.txt                 本次打包信息，自动生成
```

用 `cat dist-info.txt` 查看打包来源（web 为网页下载，repack 为离线重打包）、本地打包时间和时区、K3s 版本、架构和展开 IP 段后的节点总数、Server 数（含首台）及 Agent 数。文件只反映打包时的配置，不记录令牌或 IP。修改配置后，重新打包会在新包内按所选配置生成这份文件并更新 SHA256SUMS，原目录保持不变。请勿手动编辑该文件。

packed_at 包含 UTC 偏移量（如 2026-12-13T15:30:00+08:00）。网页打包使用浏览器时间和时区名称（如 Asia/Shanghai），离线重打包使用执行机器的时间和时区缩写。

上图以 ARM64 为例，网页下载和离线重打包采用相同的目录结构。AMD64 的二进制名为 k3s，镜像与官方校验清单使用 amd64 后缀。请保留完整的 scripts/、templates/ 和 release/ 目录。首次创建或复制集群配置时生成 configs/，默认打包时生成 output/；这两个目录中的历史配置与 TAR 不进入新包。

**当前配置**始终是根目录的两份配置，选择列表中的 `.` 就是根目录。菜单编号和配置编号分别输入，以屏幕列出的路径为准。选择配置时直接回车可返回菜单。选择其他配置不会改写根目录文件，也不会改变本目录 install.sh 使用的配置。要部署某个命名集群，请将该集群的新 TAR 分发到目标机，在新的空目录中解包后安装。

### 菜单逐项说明

| 选项 | 操作 | 结果及注意事项 |
| --- | --- | --- |
| 1 使用当前配置重新打包 | 修改根目录的 cluster.conf 或 nodes.conf 后选 1，核对接入地址、节点数量并输入 y | 使用根目录的令牌，在 output/ 生成名称含 current 的 TAR。回车取消 |
| 2 创建新的集群配置 | 输入新名称，如 production | 从 templates/ 创建 configs/production/，自动生成独立随机令牌。手动编辑其中两份文件，再选 5 打包 |
| 3 复制已有集群配置 | 选择来源编号并输入新名称，再选择令牌策略 | 回车生成新的独立令牌。仅当为同一集群扩容时输入大写 KEEP 沿用原令牌。只复制两份配置，不复制实际集群数据。独立集群务必更换节点地址、VIP 等参数 |
| 4 查看已有集群配置 | 查看根目录和 configs/ 下各配置的摘要 | 显示路径、接入地址、Server 和 Agent 数量及配置状态，不显示令牌。配置无效时按提示检查文件 |
| 5 选择集群配置进行打包 | 选择配置编号，核对摘要后输入 y | 新 TAR 解开后，所选两份配置位于 k3s-offline/ 根目录，沿用所选令牌。不会打入其他配置、备份、临时文件和历史 TAR |
| 6 校验配置及离线资源 | 选择配置编号 | 检查配置、IP 段、必需文件、发行资源及官方 SHA-256，列出本地变更。不写入 TAR，不更新原清单 |
| 7 查看节点展开清单 | 选择配置编号 | 显示各节点的编号、名称、IPv4 和角色，便于确认连续编号和分组。不会改写紧凑的 nodes.conf |
| 0 退出 | 返回终端 | 保留已创建的配置和输出文件 |

集群名称使用 1 至 64 个英文字母、数字、下划线或短横线，current 为保留名称。已有目录和同名文件均不会覆盖。模板和脚本会随每个包分发，请勿在其中写入令牌或其他客户信息。

### 三个常见场景

1. **首次创建生产集群**。选 2 输入 production，选 0 退出。编辑 configs/production/cluster.conf 和 configs/production/nodes.conf。重新运行 bash package.sh，依次选 6 校验、7 核对节点、5 打包，每次选择 production 的编号。将同一份 TAR 分发给全部节点。
2. **已有集群扩容**。找到当初实际分发的配置，只在其 nodes.conf 末尾追加节点，保留原名称、令牌和集群参数。根目录配置选 1，命名配置选 5。若要保留扩容前的副本，可先选 3 复制并输入 KEEP。只在新增节点安装，已有节点无需重装。
3. **搭建独立测试集群**。选 3，选择 production，输入 testing，直接回车生成新令牌。修改 configs/testing/ 中的机器地址和集群参数，选 6 和 7 核对后选 5 打包。不要在不同集群复用令牌。

### 文件名、校验与故障处理

默认输出为 `output/k3s-集群名称-版本-架构-年月日-时分秒.tar`。每份 TAR 都包含集群令牌，请限制目录和包的访问权限。打包成功后请核对终端打印的输出路径，避免分发旧包。

- **本地文件有改动**。如果修改了本地工具、README 或模板，选 6 会列出文件名。打包时核对改动来源，确认可信才输入 y。新包会重新生成 SHA256SUMS，排除两份可编辑配置，原始清单保持不变。修改过的工作目录不能直接通过原安装校验，请使用重新打包后在空目录解开的副本。
- **发行资源不匹配**。版本文件、官方安装脚本、官方校验清单、二进制或镜像校验失败时停止。请从可信的同版本、同架构原包恢复，不要手改校验值。校验清单只能检测文件变化，不能替代可信来源。
- **目录已存在或空间不足**。换用新名称或释放空间后重试。检查配置目录内两份文件齐全且不是符号链接。扩容时务必找回原配置，不要用选项 2 覆盖已有集群的令牌。

### 不使用菜单的命令行方式

直接使用 package.sh 的 generate-config 和 repack 子命令，参数与菜单共用同一套处理逻辑。配置目录和输出路径均相对于离线包根目录解析。以下是独立用法，已有同名配置时跳过创建步骤。

```bash
bash package.sh generate-config configs/production       # 从默认模板创建独立配置
bash package.sh generate-config configs/testing configs/production
bash package.sh generate-config configs/expansion configs/production --keep-token
bash package.sh repack --check configs/production        # 仅校验
bash package.sh repack                                  # 根目录配置，输出到 output/
bash package.sh repack configs/production                # 命名配置，输出到 output/
bash package.sh repack . ../expanded.tar                 # 也可指定尚不存在的 TAR 路径
```

不指定新目录时，bash package.sh generate-config 会创建 configs/cluster-时间戳。指定自定义路径时请先创建父目录。

## 卸载

卸载仅处理本机，**将删除本机 K3s 数据，包括数据目录内的快照和本地卷**。先将快照、令牌和卷备份到其他位置，迁移工作负载，按维护流程从集群移除节点。移除 Server 前确认剩余 etcd 成员仍可组成法定多数。脚本不会代替你迁移工作负载或删除集群中的 Node 对象。

在目标机的解包目录执行以下命令。

```bash
sudo bash uninstall.sh --dry-run  # 仅检查并预览
sudo bash uninstall.sh            # 输入本机节点名确认，直接回车取消
```

脚本从 /etc/rancher/k3s/dockerboost-install 读取本机安装记录，核对节点名称、IP 和数据目录标识，按角色调用官方 k3s-uninstall.sh 或 k3s-agent-uninstall.sh。卸载沿用安装时的数据路径，不读取包内后来修改的配置。官方脚本会清理服务、程序及本机运行文件。成功后清理本工具写入的 /etc/default/k3s 或 /etc/default/k3s-agent。离线包中的令牌仍需妥善保管。

遇到目录替换、角色冲突或环境文件被修改时停止，请核实后再操作。旧版安装和其他工具安装的节点没有本机记录，需根据实际数据目录按[官方卸载指南](https://docs.k3s.io/installation/uninstall)处理。

[官方离线安装](https://docs.k3s.io/installation/airgap) · [内置 etcd 高可用](https://docs.k3s.io/datastore/ha-embedded) · [证书管理](https://docs.k3s.io/cli/certificate)
