# LiteLLM 画像生成のレスポンス記録（2026年1月）

> [!WARNING]
> これは2026年1月17日時点の履歴資料です。現在の実行用サンプルではありません。
> `dall-e-3` は2026年5月12日、`gpt-image-1` は2026年10月23日に停止しています。

当時の `litellm-image-generation.http` を実行したときのレスポンスです。ヘッダー、処理時間、利用量、URL などの値は採取時点の記録であり、実行ごとに変わります。現在使用するモデルは、[`litellm-image-generation.http`](./litellm-image-generation.http)を確認してください。

## `gpt-image-1`

```http
HTTP/1.1 200 OK
date: Sat, 17 Jan 2026 07:19:15 GMT
server: uvicorn
content-length: 2335634
content-type: application/json
x-litellm-call-id: 075f47e7-61ce-491a-9493-0e89df44be56
x-litellm-model-id: 82ed1e69-0c95-4626-9fc9-1aae46e0c6de
x-litellm-model-api-base: https://api.openai.com
x-litellm-version: 1.80.13
x-litellm-response-cost: 0.042300000000000004
x-litellm-key-spend: 1.0644761649999999
x-litellm-response-duration-ms: 20492.051
Connection: close

{
  "created": 1768634374,
  "background": null,
  "data": [
     {
      "b64_json": "iVBORw0KGgoAAAANSUhEUgAABAA ..."
     }
  ],
  "output_format": "png",
  "quality": "medium",
  "size": "1024x1024",
  "usage": {
    "total_tokens": 1068,
    "input_tokens": 12,
    "input_tokens_details": {
      "image_tokens": 0,
      "text_tokens": 12
    },
    "output_tokens": 1056
  }
}
```

`b64_json` に、Base64 形式の画像データが返されています。この例では、実データの大部分を省略しています。

## `dall-e-3`

```http
HTTP/1.1 200 OK
date: Sat, 17 Jan 2026 07:29:32 GMT
server: uvicorn
content-length: 1321
content-type: application/json
x-litellm-call-id: 15854271-48a8-4b61-9b2a-caccdc8b1042
x-litellm-model-id: 716bc389-f77b-456e-b4e7-b3beabad63e5
x-litellm-model-api-base: https://api.openai.com
x-litellm-version: 1.80.13
x-litellm-response-cost: 0.0399999238144
x-litellm-key-spend: 1.1666990328143998
x-litellm-response-duration-ms: 16778.23
Connection: close

{
  "created": 1768634990,
  "background": null,
  "data": [
    {
      "b64_json": null,
      "revised_prompt": "Envision a heartwarming image of a baby sea otter. The otter should be extraordinarily cute, its fur soft and fluffy, capturing the nuances of its distinct aquatic mammalian features. The shimmering, dense fur colored in a majestic shade of brown with a hint of tan, giving it an almost glowing aura. It might be floating on its back in the calm, sun-glistened sea with its tiny paws lifted playfully, illustrating the inherently frolicsome nature of otters. Tiny droplets of water may pearl atop its coat reflecting the radiant sun, adding a magical touch to this endearing image.",
      "url": "https://oaidalleapiprodscus.blob.core.windows.net/private/org-h1cHZxKO7UQLVLNqU2R2MTP3/user-dummydummy/img-dummydummy.png"
    }
  ],
  "output_format": null,
  "quality": null,
  "size": null,
  "usage": {
    "total_tokens": 0,
    "input_tokens": 0,
    "input_tokens_details": {
      "image_tokens": 0,
      "text_tokens": 0
    },
    "output_tokens": 0
  }
}
```

この例では `b64_json` は `null` で、生成画像の URL と `revised_prompt` が返されています。
