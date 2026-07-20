# kngRedeem

文件版 CDK 兑换服务。第一版不依赖数据库，库存、CDK、已售记录都保存在 `data` 目录。

## 启动

```bash
npm start
```

默认地址：

```text
http://localhost:3000/
```

页面显示的兑换地址默认是：

```text
http://118.89.30.247:8080/
```

如果后面要换地址，可以启动前设置：

```bash
set REDEEM_BASE_URL=https://your-domain/
npm start
```

## 数据文件

库存文件：

```text
data/stock/k12.txt
```

一行一个账号。

CDK 记录：

```text
data/cdks.json
```

已售记录：

```text
data/sold/k12.jsonl
```

## 生成 CDK

```bash
curl -X POST http://localhost:3000/api/admin/cdk/create \
  -H "Content-Type: application/json" \
  -d "{\"product\":\"k12\",\"qty\":10,\"count\":1}"
```

返回示例：

```json
{
  "cdks": ["JQL8YZZHH3MR-10"]
}
```

## 兑换 CDK

```bash
curl -X POST http://localhost:3000/api/redeem \
  -H "Content-Type: application/json" \
  -d "{\"cdk\":\"JQL8YZZHH3MR-10\"}"
```

兑换成功后，系统会：

1. 校验 CDK 是否存在、是否未使用。
2. 按 CDK 保存的 `product` 和 `qty` 读取库存文件。
3. 从库存中取出对应数量账号。
4. 从库存文件删除这些账号。
5. 写入 `data/sold/{product}.jsonl`。
6. 标记 CDK 为 `used`。

## 后台接口保护

第一版默认不设置后台密钥，方便本地测试。正式使用时建议设置：

```bash
set ADMIN_TOKEN=your-token
npm start
```

之后后台接口需要带：

```text
Authorization: Bearer your-token
```

或者：

```text
x-admin-token: your-token
```

## 常用接口

```text
POST /api/admin/cdk/create
GET  /api/admin/cdk/list
GET  /api/admin/stock/:product
POST /api/redeem
GET  /api/config
GET  /health
```
