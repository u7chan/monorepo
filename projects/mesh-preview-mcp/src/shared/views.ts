import type { CameraViewSpec, ViewBundle } from "./types"

export function expandViewBundle(bundle: ViewBundle): CameraViewSpec[] {
  switch (bundle) {
    case "sheet_4":
      return [
        { kind: "preset", preset: "iso_fr", label: "ISO FR" },
        { kind: "preset", preset: "front", label: "FRONT (+Z)" },
        { kind: "preset", preset: "right", label: "RIGHT (+X)" },
        { kind: "preset", preset: "top", label: "TOP (+Y)" },
      ]
    case "ortho_6":
      return [
        { kind: "preset", preset: "front", label: "FRONT (+Z)" },
        { kind: "preset", preset: "back", label: "BACK (-Z)" },
        { kind: "preset", preset: "right", label: "RIGHT (+X)" },
        { kind: "preset", preset: "left", label: "LEFT (-X)" },
        { kind: "preset", preset: "top", label: "TOP (+Y)" },
        { kind: "preset", preset: "bottom", label: "BOTTOM (-Y)" },
      ]
    case "turnaround_4":
      return [
        {
          kind: "orbit",
          azimuthDeg: 35,
          elevationDeg: 20,
          label: "AZ 35 EL 20",
        },
        {
          kind: "orbit",
          azimuthDeg: 125,
          elevationDeg: 20,
          label: "AZ 125 EL 20",
        },
        {
          kind: "orbit",
          azimuthDeg: 215,
          elevationDeg: 20,
          label: "AZ 215 EL 20",
        },
        {
          kind: "orbit",
          azimuthDeg: 305,
          elevationDeg: 20,
          label: "AZ 305 EL 20",
        },
      ]
    case "single_iso":
      return [{ kind: "preset", preset: "iso_fr", label: "ISO FR" }]
  }
}
