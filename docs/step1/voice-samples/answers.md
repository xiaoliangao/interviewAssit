# 后端工程师模拟面试录音稿

每题的术语行是识别率标注，停顿行给出两段正文之间应插入的静音。录音只朗读正文。

## 01

术语 Redis、TTL、QPS、p99

停顿 1s

我把订单详情写进 Redis，给每个键的 TTL 加一点随机抖动，避免同一时间过期。
压测时同时看 QPS 和 p99，因为平均延迟会把重建缓存的慢请求藏起来。

## 02

术语 Kafka、offset、consumer lag

停顿 2s

Kafka 的消费者只有在数据库事务提交之后，才提交对应的 offset。
监控里我会同时看 consumer lag 和堆积时长，再决定是加分区还是先解决慢写入。

## 03

术语 QPS、p99、Go

停顿 3s

服务是用 Go 写的，我先在固定 QPS 下重复压测，看同一个接口的 p99。
如果尾延迟突然变高，我会把并发和工作池大小分开调整，每次只改一个变量。

## 04

术语 Redis、Lua、HTTP

停顿 1500ms

限流计数放在 Redis，用 Lua 保证递增和设置有效期是一个原子操作。
超过限额我会返回 HTTP 四二九，再给客户端重试时间，避免集中的立即重试。

## 05

术语 Kafka、outbox、MySQL

业务数据和 outbox 事件写在同一个 MySQL 事务里，后台程序读取事件并投递到 Kafka。重复投递由下游按事件编号去重，数据库提交和投递之间不需要分布式事务。

## 06

术语 p99、QPS、CDN

停顿 2500ms

我们先看 CDN 的命中率和回源 QPS，区分边缘节点慢和源站慢。
高峰期即使总吞吐稳定，我也会单独看回源请求的 p99 和各地区的差异。

## 07

术语 PostgreSQL、MVCC、WAL

在 PostgreSQL 里，长事务会延迟清理 MVCC 的旧版本。我会排查事务起始时间，再看 WAL 生成速率和复制延迟，因为两组指标对应不同的问题。

## 08

术语 Redis、Bloom filter、QPS

停顿 1s

我在 Redis 前加了 Bloom filter，用它拦住明显不存在的商品编号。
过滤器可以有假阳性，所以数据库仍然是最终依据，我会观察回源 QPS 有没有下降。

## 09

术语 Kafka、rebalance、p99

停顿 2s

Kafka 做 rebalance 时会出现短暂停顿，我们按消费者组观察分区重新分配。
判断影响不能只看有没有丢消息，我也会看事件从生产到入库的 p99。

## 10

术语 gRPC、deadline、p99

停顿 3s

入口拿到 HTTP 请求之后，我会把剩余时间换算成内部 gRPC 调用的 deadline。
下游重试必须扣掉已经消耗的时间，并且在剩余预算不够时停止，这样才守得住 p99。

## 11

术语 Kubernetes、HPA、QPS

Kubernetes 的 HPA 我会先按每个实例能承担的 QPS 设置预期，再测扩容冷启动。CPU 使用率只是辅助指标，队列长度和处理速率能更早暴露堆积。

## 12

术语 Kafka、schema registry、Avro

停顿 1500ms

团队用 Kafka 传订单事件，消息格式用 Avro，版本登记在 schema registry。
新增字段时给出默认值，并让旧消费者读取新版事件的样本，确认兼容再上线。

## 13

术语 Redis、MySQL、TTL

停顿 2500ms

写入时我先更新 MySQL 再删除 Redis 键，避免缓存里固定保留旧值。
TTL 只是兜底，我也会记录删除失败，补偿任务按幂等操作重试。

## 14

术语 B-tree、EXPLAIN、MySQL

在 MySQL 上检查慢查询时，我先跑 EXPLAIN，看有没有走预期的 B-tree 索引。索引列的顺序由实际过滤和排序条件决定，后续再用类似生产的数据分布验证。

## 15

术语 Kafka、dead letter queue、offset

停顿 1s

Kafka 的某一条消息如果总是处理失败，我最多让它按退避策略重试几次。
再失败就放进 dead letter queue，把原始 offset 一起存下，方便排查和定向回放。

## 16

术语 SLO、p99、QPS

停顿 2s

这条链路的 SLO 按五分钟窗口算，我把错误比例和 p99 都记进同一张看板。
告警会结合 QPS，流量极少时我也保留错误事件，供值班人员核对具体请求。

## 17

术语 Go、goroutine、pprof

停顿 3s

在 Go 服务里，我会先用 pprof 看 goroutine 是被网络、锁还是通道卡住。
排查时再采一份正常流量的对照数据，只有异常版本明显多出的栈才值得优先追。

## 18

术语 Redis、Kafka、idempotency key

支付流程收到重复回调时，先在业务库检查 idempotency key，再走订单状态更新。Redis 只用来减少重复查询，Kafka 的重复投递由同一套状态判断拦住。

## 19

术语 OpenTelemetry、trace ID、p99

停顿 1500ms

OpenTelemetry 采集调用跨度，入口创建 trace ID 并传给下游。
当 p99 变差时，我按慢请求筛 trace，再观察有没有共同卡在同一个依赖或 SQL。

## 20

术语 Redis、Kafka、QPS、p99

停顿 2500ms

高峰期我让 Redis 扛读流量，用 Kafka 排队处理可以稍后完成的写任务。
演练时先抬高 QPS，再降低下游处理速率，同时核对前台 p99 和后台堆积能否恢复。
