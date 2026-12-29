export type ModelInfo = {
  name: string
  parameters: string
  quantization: string
  architecture: string
  device: string
  threads: number
  fileBytes?: number
  license: string
  engine: string
  source?: string
}

type SpeechModel = {
  version: string
  speech?: {
    name: string
    task: string
    size_label: string
    weight_type: string
    architecture: string
    device: string
    threads: number
    file_bytes?: number
    license: string
    source?: { repository?: string }
  }
}

function webUrl(value = '') {
  const url = URL.parse(value)
  return url?.protocol === 'https:' || url?.protocol === 'http:' ? url.href : undefined
}

export async function fetchModel(speechUrl: string): Promise<ModelInfo> {
  const response = await fetch(`${speechUrl}/v1/models`, { signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw new Error(`GET /v1/models: ${response.status}`)
  const { data } = (await response.json()) as { data: SpeechModel[] }
  const model = data.find(({ speech }) => speech?.task === 'recognition')
  if (!model?.speech) throw new Error('No recognition model')
  const { speech, version } = model
  return {
    name: speech.name,
    parameters: speech.size_label,
    quantization: speech.weight_type,
    architecture: speech.architecture,
    device: speech.device,
    threads: speech.threads,
    fileBytes: speech.file_bytes,
    license: speech.license,
    engine: `speech.cpp ${version}`,
    source: webUrl(speech.source?.repository),
  }
}
