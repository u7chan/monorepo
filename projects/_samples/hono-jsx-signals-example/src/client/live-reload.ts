export const startLiveReload = () => {
  let loadedVersion: string | undefined

  new EventSource('/live-reload').onmessage = ({ data }) => {
    loadedVersion ??= data
    if (data !== loadedVersion) location.reload()
  }
}
