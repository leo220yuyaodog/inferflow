# 昇腾执行指南

## 选择路径

- 已有 API 只需要服务地址和模型 ID。适用于已有推理服务的团队。
- vLLM Ascend 路径面向一台已分配资源的 Linux 主机。执行端在目标主机运行，支持单实例混部、多个 P 与 D 实例、各角色独立 TP。尚未在真实 NPU 上验证，首次使用先跑小模型。
- [多机 SSH](ssh.md) 支持一台机器一个 P 或 D 实例，以及远端路由与压测。多机 EP、专有运行时和自定义脚本通过节点 Driver 或集群适配器接入。页面的 TP 预览不代表 EP 拓扑。
- 云资源页只读查询或导入。不会购买、开关、远程登录或释放 ECS。节点名称是实验标签，不能改变本机执行目标。

## 第一次部署

1. 按 [vLLM Ascend 安装文档](https://docs.vllm.ai/projects/ascend/en/latest/getting_started/installation.html) 确认芯片、架构、驱动、固件、CANN 和镜像兼容。准备 Docker、Ascend Docker Runtime、npu-smi、可写的独立工作目录和足够的镜像、权重空间。核对设备实际空闲状态。
2. 若有华为云 CLI，使用管理员预先配置的只读凭据和 FLOW_REGION。点击“查询华为云 ECS”调用 [ListServersDetails](https://support.huaweicloud.com/intl/zh-cn/clir-ecs/ecs_cli_02.html)，仅显示前 100 条的名称、状态和规格。也可以从文件导入同格式的 servers 数组。平台不会代替管理员配置云凭据。
3. 选择匹配芯片和平台的受信任镜像。示例标签仅作配置演示，请使用本机确认过的镜像摘要。镜像要包含 vllm、vllm-ascend、python 和相应下载库。选择 Hugging Face 时需 huggingface_hub，选择 ModelScope 时需 modelscope。权重版本可填提交号，避免浮动分支改变对照条件。
4. 在执行端设置环境变量后启动。示意命令如下，镜像值需替换。

```sh
export FLOW_ASCEND_IMAGE='your-registry/ascend-vllm:tested'
./inferflow-linux-arm64
```

5. 在“部署配置”选择混部、TP 1，确认权重仓库、模型支持的上下文和设备映射。回到“资源环境”运行巡检。程序检查 Linux、npu-smi、/dev/davinci 设备节点及 Docker 运行时，无法自动证明版本兼容、卡空闲或网络畅通。双 Die 设备请按运行时的逻辑编号配置。
6. 选择冒烟再一键运行。服务仅监听本机 18980，容器使用 host 网络和独立共享内存。下载结果保存在 inferflow-models 数据卷下按来源、仓库和版本划分的目录。服务以只读方式挂载权重。准备和部署都会重新校验下载，不会自动删除权重。
7. 在“仅压测”中逐级增加并发，记录与预期偏差。停止服务只清理带 inferflow.owner=local8787 标签的容器，保留数据卷。若执行端意外退出，请先用 `docker ps -a --filter label=inferflow.owner=local8787` 核对状态，再在页面停止旧服务。

## PD 路径

参考 [昇腾单机 Mooncake 教程](https://docs.vllm.ai/projects/ascend/en/latest/tutorials/features/pd_disaggregation_mooncake_single_node.html)。当前按 MooncakeConnectorV1 生成参数。请在镜像中预装与当前版本匹配的 Mooncake 和代理依赖，确认 HCCN、网卡及设备互通。不要直接运行未经审核的远程脚本。

- FLOW_PROXY 指向本机绝对路径，使用与镜像版本匹配并经审核的 [代理示例](https://github.com/vllm-project/vllm-ascend/blob/main/examples/disaggregated_prefill_v1/load_balance_proxy_server_example.py) 或兼容实现。以只读文件挂入代理容器，接受 prefiller-hosts、prefiller-ports、decoder-hosts、decoder-ports 等选项。
- FLOW_IFACE 是数据网卡，FLOW_HCCL_IP 是对应的非回环本机 IPv4 地址。更改后重启执行端。
- 先用相同 TP 验证 1P1D。P 和 D 按设备列表顺序分配。每实例 DP 为 1，HTTP 端口从 19000 递增，KV 基础端口从 30000 按 100 递增，代理监听 18980。确保相关端口空闲，集群网络隔离。不同 TP 的可用性还受模型、硬件与传输后端约束。
- 实例健康检查通过后启动代理，发送一条最多输出一个 token 的流式请求，成功后才进入正式压测。启动失败时查看日志与容器退出原因。先检查驱动和镜像，再检查通信、显存预算和模型特性。避免同时改动多项。

## 接入已有集群

把 FLOW_ADAPTER 设为服务端管理员维护的可执行文件路径。配置 FLOW_API 指向该集群固定的 /v1 根地址，不在浏览器接收任意命令。集群配置 ID 只用于选择适配器内的白名单方案。

| 参数 | 适配器职责 |
| --- | --- |
| prepare | 读取标准输入中的方案 JSON，校验 Profile、资源、版本与容量，幂等准备镜像和权重 |
| deploy | 部署并等待端到端健康验证，通过后退出 0，失败返回非零 |
| stop | 幂等释放本次托管的服务，保留共享资源 |

部署会先调用 prepare。失败后若有残留，通过停止操作清理。适配器应限制可用 Profile、节点、镜像、参数范围与凭据，避免把输入拼入 shell，输出中不要包含敏感信息。执行端只记录最后约 4 KB 的适配器输出。取消进程不保证回滚远端作业。已在运行、无需接管生命周期的服务请选择“已有 API”。
