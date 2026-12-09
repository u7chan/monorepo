import { useEffect, useState } from "react";
import { visualViewportFit, type VisualViewportFit } from "../lib/visualViewportFit";

export function useVisualViewportFit(): VisualViewportFit | null {
  const [fit, setFit] = useState<VisualViewportFit | null>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setFit(visualViewportFit(viewport, window.innerHeight));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, []);

  return fit;
}
