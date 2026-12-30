+++
date = '2026-12-28T19:46:54+08:00'
title = '不用 Docker，也不用沙箱：用两个 Linux 用户隔离 AI Agent'
categories = ["运维"]
tags = ["Linux", "AI Agent", "权限隔离"]
+++

最近一年多，我在日常开发里越来越依赖 AI Agent。它帮我读代码、改文件、跑命令、整理资料，确实节省了大量时间。但有一个问题始终绕不过去：**Agent 在我的个人电脑上拥有的权限，和我的个人账号一样大。**

我的个人环境里有办公文档、照片和视频、浏览器资料、SSH 密钥；编程环境里则是项目代码、构建工具和 Agent 的配置。我并不担心 AI 故意搞破坏，真正的风险很具体：

- 执行清理命令时误删多媒体文件；
- 读取 `~/.ssh`、`~/.gnupg` 或浏览器里的敏感数据；
- 被项目里的提示词或脚本诱导，把个人文件发送到外部；
- 某次重构或生成脚本跑偏，把不该动的东西改坏了。

为了限制权限，我试过不少方案。

最早尝试过 `openshell`，也长期使用过 `nono` 沙箱，后来还认真考虑过 Docker，甚至一度想买一台 24 小时不关机的小主机专门跑 Agent。它们各有优点，但用久了都有一个共同的问题：**麻烦**。需要维护挂载规则、路径白名单、运行时环境和各种例外；每次新开一个项目，或者 Agent 需要访问一个新的工具链，都要重新调整沙箱配置。Docker 也一样，把开发环境塞进容器后，编辑器、调试器、语言服务和本地工具之间的衔接会变得更复杂。

用了一段时间之后，我重新审视自己的需求：**我需要的不是“运行不可信代码”的完整安全沙箱，而只是文件层面的安全边界。** 说得更直白一点：

> 让 AI 在编程环境里自由活动，但不要碰我的个人文件。

最后，我选择了一个非常朴素、几乎不需要额外维护的方案：**用两个 Linux 用户来隔离个人环境和编程环境。**

---

## 一、核心思路：两个用户，一条单向边界

方案里有两种身份：

- `me`：我的个人账号。负责桌面、办公软件、浏览器、多媒体文件、SSH 密钥，也是我本人操作电脑时使用的身份。
- `coding`：专门给 AI Agent 使用的账号。无头模式，不需要桌面，没有 `sudo` 权限，只拥有编程环境和项目代码。

权限关系是单向的：

```text
me → coding：允许，完全控制
coding → me：禁止
```

`me` 可以通过 `sudo -iu coding` 进入编程环境，也可以在属于 `coding` 组的文件上直接读写；但 `coding` 不能读取 `/home/me` 里的个人文件，更不能切换到 `me` 或获得 root 权限。

这正好符合我的威胁模型：AI 可以管理编程环境，但不能触碰个人数据。

```text
me（个人桌面）
  ├── 办公、浏览器、多媒体
  ├── ~/.ssh、~/.gnupg
  ├── 属于 coding 组，可直接读写代码
  └── OpenCode 桌面客户端（只做 UI）
          │ OpenCode 原生协议 / 127.0.0.1:49375
          ▼
coding（无头 AI 环境）
  ├── OpenCode Server
  ├── /home/coding 下的项目和工具
  ├── coding 自己的 API key、Git 密钥、MCP、插件
  └── rootless Docker（可选）
```

为了不暴露真实用户名，下文统一用 `me` 指代日常使用的个人账号。

---

## 二、创建 `coding` 用户

先创建账号并锁定密码。`coding` 不需要密码登录，只需要能被 `me` 通过本地 `sudo` 切换过去。

```bash
sudo useradd -m -U -s /bin/bash coding
sudo passwd -l coding
```

然后清理它的附加组。很多发行版在创建用户时会默认加入 `audio`、`video`、`input`、`plugdev` 等组；对于 AI 账号，这些都应该去掉。尤其不能加入 `sudo`、`docker`、`adm`、`disk`、`kvm` 等组：

```bash
sudo usermod -G coding coding
id coding
```

预期 `id coding` 只显示自己的主组 `coding`。

保护个人目录：

```bash
sudo chmod 700 /home/me
```

验证 `coding` 无法读取：

```bash
sudo -u coding ls /home/me
# 应返回 Permission denied
```

### 配置 `me` → `coding` 的 sudo 权限

新建 `/etc/sudoers.d/90-me-coding`：

```sudoers
me ALL=(coding:coding) NOPASSWD: ALL
Defaults:me env_reset
```

设置权限并检查语法：

```bash
sudo chmod 440 /etc/sudoers.d/90-me-coding
sudo visudo -cf /etc/sudoers.d/90-me-coding
```

确认 `coding` 自己没有任何 sudo 权限：

```bash
sudo -l -U coding
```

确认可以切换：

```bash
sudo -iu coding
```

---

## 三、让 `me` 直接读写 `/home/coding`

虽然 `me` 随时可以 `sudo -iu coding`，但日常用编辑器直接修改 `/home/coding` 里的代码会方便很多。做法是：**把 `me` 加入 `coding` 组，配合 setgid 目录和 `umask 002`。**

只加组是不够的，这一点我实际踩过坑。

如果文件创建出来是 `600`，即使属组是 `coding`，`coding` 也读不了；如果父目录没有 setgid，`me` 新建的文件属组还是 `me`，`coding` 同样没有权限。所以需要三件事同时成立：

1. 目录属组是 `coding`，并且带 setgid；
2. 创建文件的进程使用 `umask 002`；
3. `me` 属于 `coding` 组。

### 3.1 把 `me` 加入 `coding` 组

```bash
sudo usermod -aG coding me
```

重新登录桌面，或者当前终端执行：

```bash
newgrp coding
```

确认：

```bash
id me
# groups 中应包含 coding
```

### 3.2 设置目录权限

```bash
sudo chgrp -R coding /home/coding
sudo chmod 2770 /home/coding
```

`2770` 表示属主和属组可读写执行，其他用户无权限；最高位的 `2` 是 setgid，新文件会自动继承 `coding` 组。

给已有文件补上组读写权限。这里跳过 `.ssh` 和 `.gnupg`，避免破坏 SSH/GPG 对权限的严格要求：

```bash
sudo find /home/coding \
  \( -path '/home/coding/.ssh' -o -path '/home/coding/.gnupg' \) -prune -o \
  -exec chmod g+rwX {} +

sudo find /home/coding -type d \
  ! -path '/home/coding/.ssh*' \
  ! -path '/home/coding/.gnupg*' \
  -exec chmod g+s {} +
```

保持 SSH 目录的严格权限：

```bash
sudo chmod 700 /home/coding/.ssh 2>/dev/null || true
sudo chmod 600 /home/coding/.ssh/authorized_keys 2>/dev/null || true
sudo chmod 600 /home/coding/.ssh/id_* 2>/dev/null || true
```

### 3.3 设置 umask

在两个用户的 shell 配置里都设置：

```bash
# ~me/.bashrc
# ~me/.profile
# ~coding/.bashrc
# ~coding/.profile
umask 002
```

如果 OpenCode Server 作为 systemd user service 运行，在 unit 中加：

```ini
[Service]
UMask=0002
```

桌面 GUI 编辑器通常不会读取 `.bashrc`。如果编辑器是从桌面图标启动的，需要确保桌面登录会话本身也使用 `umask 002`，例如通过 `pam_umask` 或 `/etc/login.defs` 配置；也可以从已经设置好 umask 的终端启动编辑器。

### 3.4 用默认 ACL 兜底

`umask` 是进程级设置。桌面 GUI 编辑器、后台服务，甚至另一个用户启动的进程，未必都使用 `002`。如果希望目录本身就能约束新建对象的权限，可以给目录设置 **default ACL**。ACL 保存在文件系统上，会随目录继承，不依赖创建者的 shell 配置。

以 `/home/coding/Projects` 为例：

```bash
# 可选：先统一现有文件和目录的权限
sudo setfacl -R -m u::rwX,g::rwX,m::rwX,o::--- /home/coding/Projects

# 只给目录设置默认 ACL，之后新建的文件和子目录都会继承
sudo find /home/coding/Projects -type d \
  -exec setfacl -m d:u::rwX,d:g::rwX,d:m::rwX,d:o::--- {} +
```

各参数含义：

- `u::rwX`：owner 为 `rwX`；
- `g::rwX`：所属组为 `rwX`；
- `m::rwX`：ACL mask，限制命名用户、命名组以及所属组条目的实际有效权限；
- `o::---`：其他用户无权限；
- `d:`：default ACL，只对之后新建的对象生效；默认 ACL 必须设置在目录上。

`X` 不是 ACL 中实际保存的权限位，而是 `setfacl` / `chmod` 的符号写法：目标如果是目录，或者原本已有执行位，就按 `x` 处理，否则按 `-` 处理。因此 `getfacl` 看到的是计算后的 `rwx` 或 `rw-`，不会看到字面上的 `X`。给目录设置 default ACL 时，`X` 会按目录处理为 `x`；但之后新建的普通文件仍会结合创建时的 mode（常见为 `0666`）去掉执行位，最终得到 `rw-`，新目录则得到 `rwx`。

默认 ACL 只负责权限，不负责属主和属组：

- 所属组仍然靠目录的 setgid 位继承 `coding`；
- owner 永远是创建进程的用户，不能用 ACL 强制改成 `coding`。

查看默认 ACL：

```bash
getfacl /home/coding/Projects
```

类似：

```text
# file: /home/coding/Projects
# owner: coding
# group: coding
# flags: -s-
user::rwx
group::rwx
mask::rwx
other::---
default:user::rwx
default:group::rwx
default:mask::rwx
default:other::---
```

新建目录和文件验证：

```bash
cd /home/coding/Projects
mkdir acl-demo
touch acl-demo/test.txt

ls -ld acl-demo
ls -l acl-demo/test.txt

getfacl acl-demo
getfacl acl-demo/test.txt
```

预期结果类似：

```text
drwxrws---+ ... jmjoy coding ... acl-demo
-rw-rw----+ ... jmjoy coding ... acl-demo/test.txt
```

```text
# file: acl-demo/test.txt
# owner: jmjoy
# group: coding
user::rw-
group::rwx                      #effective:rw-
mask::rw-
other::---
```

`ls -l` 权限末尾的 `+` 表示存在扩展 ACL；目录权限中的 `s` 表示 setgid 已生效。文件里的 `group::rwx #effective:rw-` 也是正常的：`mask::rw-` 把组的有效权限限制为了 `rw-`。

需要注意，default ACL 只能在创建进程请求的 mode 范围内生效。如果程序使用 `0600` 创建文件，即使有 default ACL，组也不会凭空获得写权限。不过常见的文件创建方式使用 `0666`，此时默认 ACL 会稳定得到 owner 和 group 均为 `rw-` 的普通文件。

另外，目录设置了 default ACL 后，Linux 下新建对象的权限主要由 default ACL 和创建 mode 决定，不再依赖 `umask`；保留 `umask 002` 作为没有默认 ACL 时的兜底仍然更稳妥。

### 3.5 验证

`coding` 创建文件，`me` 写入：

```bash
sudo -u coding sh -c 'umask 002; touch /home/coding/from-coding'
ls -l /home/coding/from-coding

echo hello >> /home/coding/from-coding
```

`me` 创建文件，`coding` 读写：

```bash
umask 002
touch /home/coding/from-me
stat -c '%A %a %U %G %n' /home/coding/from-me

sudo -u coding sh -c 'echo ok >> /home/coding/from-me && cat /home/coding/from-me'
```

`from-me` 预期类似：

```text
-rw-rw-r-- 1 me coding ...
```

如果发现 `coding` 读不了文件，先看权限：

```bash
stat -c '%A %a %U %G %n' /home/coding/某个文件
stat -c '%A %a %U %G %n' /home/coding /home/coding/所在子目录
```

- `600 me coding`：setgid 生效了，但 umask 把组权限截掉了；
- `600 me me`：父目录没有 setgid，或者文件是从别处 move 过来的；
- `644 me coding`：`coding` 能读但不能写。

修复已有文件：

```bash
sudo chgrp -R coding /home/coding
sudo find /home/coding \
  \( -path '/home/coding/.ssh' -o -path '/home/coding/.gnupg' \) -prune -o \
  -exec chmod g+rwX {} +
```

---

## 四、OpenCode 桌面版：不需要 SSH

这是整个方案里让我最满意的一点。

一开始我准备让 OpenCode 桌面版通过 SSH 连接 `coding`。但仔细看了 OpenCode 的架构后，发现完全不需要：**OpenCode 本身就是客户端-服务端架构，自带连接协议和配对认证。** 会话、插件、权限和工具执行都在后台 Server 里完成；桌面版只是一个客户端。

而 Linux 的 `127.0.0.1` 是**按主机隔离，而不是按用户隔离**的。也就是说，`coding` 的 OpenCode Server 监听 `127.0.0.1` 后，`me` 的桌面客户端可以直接连接，不需要 `sshd`，不需要端口转发，也不需要把服务暴露到 `0.0.0.0`。

### 4.1 以 `coding` 身份启动 Server

先确保 `coding` 有常驻的 systemd user manager：

```bash
sudo loginctl enable-linger coding
```

切换到 `coding`：

```bash
sudo -iu coding

opencode service set hostname 127.0.0.1
opencode service set port 49375
opencode service start
opencode service status
```

这里使用 `49375` 是为了避开桌面端本地默认端口 `49374`。

生成配对链接：

```bash
opencode pair
```

输出类似：

```text
http://127.0.0.1:49375/auth/connect/...
```

把链接粘贴到 OpenCode 桌面版（Rune）的服务器地址/配对输入框即可。配对链接通常几分钟内有效，配对成功后客户端会保持登录，直到修改 Server 密码。

### 4.2 确认边界

确认只监听了回环地址：

```bash
ss -ltnp | grep 49375
```

应该只看到：

```text
127.0.0.1:49375
```

不要出现 `0.0.0.0:49375`，也不要用 `opencode pair --remote` 把服务暴露到公网。

在远程会话里让 Agent 执行：

```bash
id
echo $HOME
ls /home/me
```

预期是 `coding`、`/home/coding`，以及 `Permission denied`。

桌面版本身仍然运行在 `me` 身份下，所以有一个细节需要注意：**不要在桌面客户端启用本地 MCP、本地浏览器自动化或 GUI 插件**。所有 MCP、插件、LSP 和模型 API key 都应该配置在 `coding` 的 `~/.config/opencode` 下。桌面端只负责显示界面和连接远程 Server。

如果配对链接不小心泄露，可以修改密码，使所有已登录会话失效：

```bash
opencode service set password '一个足够长的随机密码'
opencode service start
```

### 4.3 SSH 不是必需的

既然在同一台机器上使用 OpenCode 原生协议，就不需要再启动 `sshd`。如果之前只是为了这件事才开的 SSH，可以直接关闭：

```bash
sudo systemctl disable --now ssh.socket ssh.service
```

如果以后确实需要从其他机器访问，再用 WireGuard、Tailscale 或 SSH 隧道，不要把 OpenCode 端口直接暴露到公网。

---

## 五、`coding` 如果需要 Docker：用 rootless

AI 在开发过程中经常会想跑 Docker。但**绝对不能把 `coding` 加入系统 rootful Docker 的 `docker` 组**，因为那基本等价于给它 root 权限。

正确做法是给 `coding` 单独跑一套 **rootless Docker**。

### 5.1 检查内核条件

```bash
stat -fc %T /sys/fs/cgroup
# 应返回 cgroup2fs

sysctl kernel.unprivileged_userns_clone
# Debian/Ubuntu 应为 1
```

Ubuntu 24.04+ 还要检查：

```bash
sysctl kernel.apparmor_restrict_unprivileged_userns
```

如果该值为 `1`，rootless 容器可能报 `failed to create user namespace: Operation not permitted`，需要按发行版或 Docker 官方说明配置 AppArmor profile，或者权衡后放开限制。

### 5.2 安装依赖

以 Debian/Ubuntu 为例：

```bash
sudo apt install uidmap dbus-user-session slirp4netns fuse-overlayfs

sudo apt install docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin docker-ce-rootless-extras
```

如果不需要系统级 rootful Docker，可以停掉：

```bash
sudo systemctl disable --now docker.service docker.socket
```

### 5.3 配置 subuid/subgid

检查是否有重叠：

```bash
grep -E '^(me|coding):' /etc/subuid /etc/subgid
```

如果没有 `coding` 的条目，分配一段未使用的范围：

```bash
sudo usermod --add-subuids 200000-265535 coding
sudo usermod --add-subgids 200000-265535 coding
```

确认 `newuidmap` 和 `newgidmap` 有 setuid 位：

```bash
ls -l /usr/bin/newuidmap /usr/bin/newgidmap
# 应为 -rwsr-xr-x root root
```

### 5.4 安装 rootless Docker

```bash
sudo loginctl enable-linger coding
```

以 `coding` 身份执行：

```bash
sudo -iu coding

export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"

dockerd-rootless-setuptool.sh install
```

启动用户级服务：

```bash
systemctl --user enable --now docker
systemctl --user status docker
```

把环境变量加入 `~coding/.bashrc`：

```bash
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"
```

验证：

```bash
docker info | grep -i rootless
docker run --rm hello-world
```

rootless Docker 容器中的 root 会映射成 `coding` 的子 UID，不再拥有宿主机 root 权限。但仍然不要在不可信容器里挂载整个 home：

```bash
# 不推荐
docker run -v /home/coding:/host ...

# 只挂载当前项目
docker run --rm -v /home/coding/projects/foo:/work -w /work ...
```

如果不想用 Docker，也可以选择 rootless Podman，安装方式类似：

```bash
sudo apt install podman uidmap slirp4netns fuse-overlayfs
sudo -iu coding podman info
```

---

## 六、这个方案保护了什么，没保护什么

两个 Linux 用户的方案很轻量，但它不是万能的。需要清楚它的边界。

### 它解决得很好的问题

- AI 无法读取 `/home/me` 下的个人文件、SSH 密钥和浏览器数据；
- AI 在个人账号权限下无法执行任何操作；
- `me` 可以方便地读写项目文件，不需要每次都通过 `sudo` 看代码；
- OpenCode 桌面端保留原生体验，不需要额外的 SSH 配置；
- rootless Docker 满足日常容器开发需求，又不会给 `coding` root 权限。

### 它不能替代的东西

- **共享内核**：两个用户仍然运行在同一个内核上，面对真正的内核漏洞，它不是 VM 级别的隔离。如果 Agent 会执行高度不可信的代码，可以把 `coding` 放进虚拟机或独立机器，桌面端继续通过原生协议或 SSH 隧道连接。
- **localhost 是共享的**：`me` 在本机启动的服务，`coding` 也能访问；反过来也一样。本机服务该加认证的还是要加认证。
- **网络隔离**：用户隔离不会限制网络。`coding` 仍然可以访问局域网和公网；如果在意 NAS、路由器等内网资源，需要额外的防火墙规则或网络命名空间。
- **不要执行 AI 写的代码**：`me` 可以直接编辑 `coding` 的文件，但不要把 AI 生成的脚本、构建命令或测试直接用 `me` 身份运行。代码执行仍然应该留在 `coding` 或 rootless 容器里。
- **备份仍然重要**：权限只能防“读不到”，防不了“有权限时的误删”。代码和重要数据仍然应该有 Git、快照或备份。

---

## 七、最后

我并不是说沙箱和容器不好。它们在“运行不可信代码”这个问题上非常重要。但对我的日常使用来说，需求其实很朴素：**我只想让 AI 待在一个属于它自己的编程环境里，不碰我的个人文件。**

两个 Linux 用户正好用最小的复杂度换来了这个边界：

- 不需要维护复杂的挂载规则；
- 不需要给每个项目单独配置沙箱；
- 不需要为了让桌面工具连上远程环境而额外维护 SSH；
- 不需要改变已有的编辑器和命令行工作流。

**最好的安全方案，往往是那个你真的愿意一直用下去的方案。** 对我来说，这次做减法的结果，反而比之前所有复杂的沙箱都更稳定、更顺手。
