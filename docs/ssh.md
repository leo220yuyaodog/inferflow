# 多机 SSH 接入与远程压测

## 先看路径

浏览器 → 内网控制机上的 InferFlow → SSH → 多台 Linux 推理节点和一台压测机。控制机可以是同一 VPC 的 ECS 或已接通内网的电脑。只有控制机保存 SSH 登录配置，节点程序随 SSH 命令运行，退出后不留管理监听端口。代理和压测放在同一台机器，压测流量不经过浏览器和 SSH 隧道。

[GitHub Pages](https://leo220yuyaodog.github.io/inferflow/) 右上角“多机 SSH”可规划、校验、保存和导出。公开站没有内网权限。在私有执行端可从头填写或导入 JSON。不要把密码、私钥或云访问令牌填入网页。敏感 IP 清单请只在私有端填写。

| 角色 | 示例数据网 IP | 作用 |
| --- | --- | --- |
| 控制机 | 10.42.1.10 | Web 工作台、SSH 调度、结果归档 |
| P1、P2 | 10.42.1.11、10.42.1.12 | 各自加载权重并执行 Prefill |
| D1 | 10.42.1.13 | 执行 Decode |
| 代理与压测机 | 10.42.1.14 | 启动代理、发送流式请求、回传指标。也可复用一个工作节点 |

## 一次性准备

1. 从 [Releases](https://github.com/leo220yuyaodog/inferflow/releases) 下载同版本的控制机和节点文件，核对 SHA256SUMS。控制机需有 OpenSSH 客户端。所有节点用 Linux 版，按实际系统架构选择 arm64 或 amd64。控制机不需要 NPU。
2. 由管理员配置控制机运行账号的 SSH 密钥或代理，在可信渠道核对每台机器的主机指纹并加入 known_hosts。使用同一运行账号的 ~/.ssh/config 配置用户、端口和跳板机。示例如下，换成自己的账号及路径。管理网可直达时省略 ProxyJump。若控制机通过管理 IP 登录，可给每个数据 IP 设置对应的 HostName。

```sshconfig
Host lab-gateway
    HostName bastion.example.org
    User operator
    IdentityFile ~/.ssh/lab

Host 10.42.1.11 10.42.1.12 10.42.1.13 10.42.1.14
    User inference
    Port 22
    IdentityFile ~/.ssh/lab
    IdentitiesOnly yes
    ProxyJump lab-gateway
```

3. 在每台参与的 Linux 主机上，由管理员安装已核验的二进制，例如 `sudo install -m 0755 inferflow-linux-arm64 /usr/local/bin/inferflow`。创建 /etc/inferflow-node.json，由管理员维护，运行账号只需读取。例子如下。IP 必须换成**本机**数据网 IP。Interface 是该机真实数据网卡。Image 需改成与硬件和模型匹配、经验证的镜像，所有参与节点与网页填写相同值。Proxy 只在代理压测机需要。

```json
{
  "IP": "10.42.1.11",
  "Interface": "eth0",
  "Image": "registry.example.org/ascend/engine:tested",
  "Proxy": "/opt/inference/proxy.py"
}
```

4. 内置路径要求 SSH 非交互会话能找到 docker 和 npu-smi，工作机配置好 Ascend Docker Runtime、设备、驱动和通信网络。Docker 权限具有很高的主机权限，只交给受信任的运维账号。镜像应包含下载库、vLLM Ascend 及匹配的 Mooncake。代理机需要 Docker 和与镜像配套、已审核的[代理脚本](https://github.com/vllm-project/vllm-ascend/blob/main/examples/disaggregated_prefill_v1/load_balance_proxy_server_example.py)。请按[官方多机指南](https://docs.vllm.ai/projects/ascend/en/latest/tutorials/features/pd_disaggregation_mooncake_multi_node.html)检查通信及机型差异。工作端口按 P、D 顺序从 19000 递增，KV 基础端口从 30000 步进 100，路由只绑定压测机 127.0.0.1:18980。确保端口空闲，限制内网访问范围，避免服务暴露在公网。
5. 在控制机设置精确 IP 白名单并启动。不要配置网段、扫描或通配符。已有服务先确认空闲再重启，以加载新变量。

```sh
export FLOW_SSH_NODES='10.42.1.11,10.42.1.12,10.42.1.13,10.42.1.14'
./inferflow-linux-arm64
```

Windows 控制机使用 PowerShell。

```powershell
$env:FLOW_SSH_NODES='10.42.1.11,10.42.1.12,10.42.1.13,10.42.1.14'
.\InferFlow.exe
```

控制机在远端时，在电脑上执行 `ssh -N -L 8787:127.0.0.1:8787 operator@10.42.1.10` 后打开 [私有工作台](http://127.0.0.1:8787/)。本机已有执行端时换本地端口并使用反向代理设置正确的上游 Host，或先停用空闲的本机实例。多终端应访问同一受控服务，详见 [访问与口令配置](../README.md)。

## 新人日常操作

1. 点击“多机 SSH”。按表填前两个 IP 到 P，第三个到 D，第四个到压测机。点“按地址设置 P/D 配比”得到 2P1D。每个工作节点从**自己的**逻辑设备列表起始位置分配，默认每机一实例。混部只填一个 D，压测 IP 同 D。
2. “测试 SSH”分别检查非交互登录以及节点文件可执行、配置可读。失败时在实验记录查看具体角色、IP 与错误。此步不启动容器。
3. 填入批准的镜像、模型、版本和设备列表，核对 TP、上下文和显存。“环境联检”检查配置匹配与设备条件，无法保证跨机 KV 通信正常。
4. 在“压测验收”先选“冒烟”，再点“一键运行”。控制机等所有节点检查完成后并行准备资源，等待所有工作实例就绪，再启动路由并做单 token 探测，最后下发压测任务。远端各阶段结束后回传日志，压测结束后回传各档结果。不要在另一个控制机并发操作同一套资源。
5. 服务保留时，只改负载或验收参数，点击“仅压测”。若要改变配比、镜像或部署参数先“停止服务”。部署失败会尝试按部署编号与角色清理，失败时保留登记供重试。网络中断或取消并不保证远端进程停止，请复核节点与容器。推理权重留在数据卷中。

## 950DT 专用模型

内置模板是每台一实例的 vLLM Ascend + MooncakeConnectorV1，假定各实例能独立装下模型，TP 最多 8。它不自动推导跨机 EP、DP 或 PP，也不证明指定模型已支持 950DT。请核对[模型支持矩阵](https://docs.vllm.ai/projects/ascend/en/main/user_guide/support_matrix/supported_models.html)及模型对应的教程，例如 [DeepSeek-V4.1-Flash](https://docs.vllm.ai/projects/ascend/en/latest/tutorials/models/DeepSeek-V4.1-Flash.html)。专有网络、HIXL、UB 或特定量化镜像可能需要额外配置。

已有适配脚本时，在节点配置文件增加 `"Driver": "/opt/inference/driver"`。该程序接管所在节点的 check、prepare、deploy、route、stop，接收一个固定动作参数，从标准输入读取 JSON，结构为 `{Action, Deployment, Target: {IP, Role, Index}, Plan}`，Role 为 prefill、decode、mixed 或 load。按角色幂等执行，部署与路由需在健康检查通过后才返回 0。route 应在本机 127.0.0.1:18980 提供兼容 /v1/chat/completions 的流式接口。bench 由压测机上的 InferFlow 内置执行。Driver 必须校验输入并使用预置命令，不可将浏览器数据直接拼接到 shell。复杂跨机组网也可用原有集群适配器。

当前已用模拟节点验证流程，未在真实 950DT 集群联调。
