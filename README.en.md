<div align="center">

<a href="https://docker.coolcat.win/"><img src="docs/assets/github-ocean-header.svg" width="100%" alt="The DockerBoost whale surfing across ocean waves" /></a>

[简体中文](README.md) · **English**

**Install Docker, generate pull commands, and take images offline.**

[Live demo](https://docker.coolcat.win/) · [Workflow comparisons](#use-cases) · [Local development](#local-development) · [Deploy](#deployment) · [Documentation](#documentation)

</div>

DockerBoost is a Docker toolkit for Cloudflare Workers and EdgeOne Pages. Generate installation and pull commands, configure registry mirrors, and prepare offline archives from one page. The server streams image data while your browser or terminal builds TAR archives locally. The download machine can run without Docker.

<p align="center">
  <a href="docs/assets/workflow-demos/project-architecture-our-en.gif"><img src="docs/assets/workflow-demos/project-architecture-our-en.gif" width="100%" alt="DockerBoost architecture and download flow: a browser or terminal requests Registry data through the API on Cloudflare Workers or EdgeOne Pages; the server streams config and layers back for local TAR assembly, then the archive is copied to a Docker host for import" /></a>
</p>

## What you can do

| Tab | What it does |
| --- | --- |
| Install | Install Docker online or download an offline bundle for Docker + Compose or K3s with node settings |
| Setup | Copy Linux setup and restore commands with rollback on restart failure, or merge the mirror JSON manually |
| Pull | Generate pull and tag commands by platform, including for image lists and Compose files |
| Download | Download image TARs in the browser or terminal. Both support batches, and the browser has stop and retry controls |
| Convert | Convert common `docker run` and Compose settings locally. Ports and volumes require short syntax. Unknown run flags stop conversion. |
| Manual | Find Docker and Compose examples by command name, option or task |

Pull and Download share single-image selections. Choose a platform even when only one is available. Platforms specified in commands, Compose files, or shared links are prefilled. Choose a source manually or automatically for individual images. Batch queues choose sources automatically and support both bulk and per-image platform selection. Share Docker and K3s installation settings, individual image settings, or a download queue with a link. The browser creates the link locally and looks up image or release information when the link opens.

## Use cases

[01 Offline install](#01-install-docker-and-compose-offline) · [02 Offline image transfer](#02-take-an-image-offline-from-the-browser) · [03 Queue sharing](#03-share-an-image-download-queue) · [04 Compose batch export](#04-export-a-batch-of-images-from-compose)

Compare the traditional workflow on the left (amber) with DockerBoost on the right (blue). The ring tracks the current step, and the three bars track the full workflow. Click a clip to see it full size.

### 01. Install Docker and Compose offline

- **Traditional workflow** Download Docker and Compose separately, check the target architecture, copy the files, and configure the systemd service.
- **DockerBoost** Pick an architecture and Docker version. Optionally set the data directory, registry mirrors, log rotation and live-restore. Download one bundle with Docker, Compose, checksums, and an installer. After extracting it on the target Linux machine, you can still edit `daemon.json` before the first installation.

<p align="center">
  <a href="docs/assets/workflow-demos/offline-docker-install-traditional-en.gif"><img src="docs/assets/workflow-demos/offline-docker-install-traditional-en.gif" width="49%" alt="Traditional workflow — Find Docker and Compose binaries separately, check the architecture, then copy the binaries and configure systemd" /></a>
  <a href="docs/assets/workflow-demos/offline-docker-install-our-en.gif"><img src="docs/assets/workflow-demos/offline-docker-install-our-en.gif" width="49%" alt="DockerBoost — Select x86_64 and a Docker version, download a bundle with Compose, and run the included installer offline" /></a>
</p>

### 02. Take an image offline from the browser

- **Traditional workflow** Run `docker pull` on a connected Docker host, then use `docker save` to export the TAR.
- **DockerBoost** Select a public image and platform in a connected browser. The browser downloads and verifies the layers, then builds the TAR locally.

<p align="center">
  <a href="docs/assets/workflow-demos/offline-image-transfer-traditional-en.gif"><img src="docs/assets/workflow-demos/offline-image-transfer-traditional-en.gif" width="49%" alt="Traditional workflow — Pull the linux/amd64 nginx image on a connected Docker host, save it as a TAR, and import it on the target" /></a>
  <a href="docs/assets/workflow-demos/offline-image-transfer-our-en.gif"><img src="docs/assets/workflow-demos/offline-image-transfer-our-en.gif" width="49%" alt="DockerBoost — Select nginx and linux/amd64 in the browser, assemble the TAR locally, and import it on the target" /></a>
</p>

Copy the TAR to the target machine running Docker and import it with `docker load`.

### 03. Share an image download queue

- **Traditional workflow** The sender pulls the images, exports them as TARs, and uploads them for the teammate to download.
- **DockerBoost** The sender shares a queue link. Opening it restores the image names, tags, and platforms so the teammate can start downloading when needed.

<p align="center">
  <a href="docs/assets/workflow-demos/image-queue-sharing-traditional-en.gif"><img src="docs/assets/workflow-demos/image-queue-sharing-traditional-en.gif" width="49%" alt="Traditional workflow — The sender pulls the images and uploads two TAR files, then the teammate downloads both attachments" /></a>
  <a href="docs/assets/workflow-demos/image-queue-sharing-our-en.gif"><img src="docs/assets/workflow-demos/image-queue-sharing-our-en.gif" width="49%" alt="DockerBoost — The sender shares a link that restores image names, tags, and platforms so the teammate can download when needed" /></a>
</p>

### 04. Export a batch of images from Compose

- **Traditional workflow** Copy image references from Compose and repeat `docker pull` and `docker save` on a connected Docker host.
- **DockerBoost** Import Compose, add the images you want, and choose a platform. Run one command on a connected machine to download in parallel and save one TAR per image.

<p align="center">
  <a href="docs/assets/workflow-demos/compose-batch-export-traditional-en.gif"><img src="docs/assets/workflow-demos/compose-batch-export-traditional-en.gif" width="49%" alt="Traditional workflow — Find three images in Compose, then pull and save each one as a TAR on a Docker host" /></a>
  <a href="docs/assets/workflow-demos/compose-batch-export-our-en.gif"><img src="docs/assets/workflow-demos/compose-batch-export-our-en.gif" width="49%" alt="DockerBoost — Import Compose, copy one terminal command, and download three images concurrently as separate TAR files" /></a>
</p>

The clips simplify the interface. See the next section for the requirements that apply. [Animation project and export instructions](tools/workflow-demos/README.en.md)

## Requirements and limitations

### Image downloads and batch input

- **Public images** Automatic lookup prioritizes Docker Hub mirrors. After automatic lookup, the selector shows the registry hostname. Batch rows show the full image address. Only platforms from the selected source are listed. Check the source if a different registry supplies a matching name. Availability depends on cached images, upstream authentication, rate limits, and network conditions.
- **Full image addresses** Configured hosts use their matching source. For other hosts, including `docker.io` by default, DockerBoost searches configured sources for the same repository and keeps the original name for tagging and archiving. Identical tags can point to different content. Check the selected source or specify a digest.
- **Browser downloads** Use a browser with OPFS support and enough disk space. Batch exports may prompt you to allow multiple downloads.
- **Terminal downloads** The scripts require `sh`, `curl`, `jq`, `tar`, and other common tools. Offline installation bundles also require `sha256sum`. Scripts remove temporary files on normal exit, failure, or catchable interruption.
- **Compose input** Run `docker compose config` first to expand variables and multiple files. The importer reads images and platforms. Handle `build` in your local Docker workflow.

### Offline K3s installation

Under **Install → K3s**, choose a release, architecture (ARM64 by default) and optional Helm 4 version (disabled by default). Edit the prefilled `nodes.conf` with one name pattern, IP range and role per line, preview the expanded nodes, and configure the VIP, networks, components and snapshot policy. Defaults are three schedulable servers and one agent with embedded etcd and containerd. Download in the browser or copy the command to a connected Linux terminal. **Download once per cluster** and securely distribute the same TAR to all nodes. Enter an 8–512 character cluster token or leave it blank to generate an 8-character alphanumeric token locally. Use a longer random token in production. **Share links and download commands include entered or imported tokens in plain text.** Keep them private.

To expand a cluster, choose **Install → K3s → Import existing TAR**, select your trusted original archive, append nodes and select **Export TAR**. By default, the browser reuses the original token, versions and files locally without downloading them again. Install only on new nodes.

Extract the archive, enter `k3s-offline/` and review `cluster.conf` and `nodes.conf`. Run `sudo bash install.sh` on the first server, then the remaining servers and finally agents. After installation, optionally match the Linux hostname to the node name, or run `sudo bash scripts/set-hostname.sh` later. Run `bash package.sh` to create, copy, validate and package multiple cluster configurations offline. To expand, retain the original token and append nodes before repacking. Before uninstalling, back up node data and preview the operation with `sudo bash uninstall.sh --dry-run`. See the [bundled guide](src/client/features/install/k3s/offline/README.md) for prerequisites, offline cluster creation, certificate checks and removal.

### Docker installation and configuration

- **Offline installation** Supports systemd Linux with dependencies such as `iptables` and `ip6tables`. DockerBoost selects the latest stable Compose build for the chosen architecture. Follow the bundled `readme.md`. Uninstall supports both bundled and package-manager/static Docker installations while keeping images and volumes; conflicting installations are automatically uninstalled before installing.
- **Online installation and mirrors** Online installation uses LinuxMirrors scripts. Restart Docker after applying mirror settings. On Docker Desktop, use its settings interface.
- **Site updates** Older pages or copied versioned download commands may expire. Refresh the page and copy the command again.

## Local development

Use **Node.js 22 or later** and **pnpm 12.14.0**. Install dependencies and start Wrangler from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

Open the URL printed in your terminal. Wrangler builds and watches changes automatically. Run the full checks before contributing.

```sh
pnpm run validate
```

See the guide for prerequisites, debugging entry points, and individual checks. [Local development and tools](docs/development.md) · [Contributor instructions](AGENTS.md)

## Deployment

Install dependencies first. Set public page settings and default image sources in `config.js`. Platform settings live in `wrangler.jsonc` and `edgeone.json`. Custom registries use the [`host` field](docs/api.md#镜像源配置). When upgrading, update `IMAGE_SOURCES` and regenerate links and commands that use old source IDs.

### Cloudflare Workers

Set the Worker name in `wrangler.jsonc`, then sign in and deploy.

```sh
pnpm exec wrangler login
pnpm run deploy
```

### EdgeOne development and deployment

Sign in, link the project, and deploy.

```sh
pnpm exec edgeone login
pnpm exec edgeone makers link
pnpm run deploy:edgeone
```

The deploy commands build the complete project for both platforms. The EdgeOne script uses `--area overseas` and publishes the static assets and edge functions together.

GitHub Actions validates pull requests and deploys the configured platforms after validation on pushes to `main`. Manual runs let you select a branch and platform and update the corresponding production site. [Authentication, previews, and runtime variables](docs/deployment.md)

## Project structure

| Location | Purpose |
| --- | --- |
| `src/client/` | Page, six tool tabs, and shared styles |
| `src/api/`, `edge-functions/` | Hono APIs, streaming Registry proxy, and platform entry points |
| `src/common/` | Pure logic shared by the client and API, including image reference parsing and archive naming |
| `public/`, `scripts/` | Site assets, build tooling, and architecture checks |
| `tools/workflow-demos/`, `docs/assets/workflow-demos/` | README animation project and exported GIFs |
| `tests/` | API, script, archive, and frontend logic regression tests |
| `docs/` | Development guides, specifications, plans, and historical records |

See the architecture guide for directory responsibilities and dependency directions. [System architecture](docs/architecture.md)

## Documentation

Detailed guides are in Chinese.

- Look up API endpoints and image source configuration. [API reference](docs/api.md)
- Learn how downloads, archives, retries, and queue sharing work. [Download tasks and caching](docs/downloads.md)
- Find other topics, development plans, and historical records. [Full documentation index](docs/README.md)
