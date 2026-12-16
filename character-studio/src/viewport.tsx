import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Stage } from "./Stage";
import { state, ui, useStudio } from "./store";

let stage: Stage;
function View() {
  const { gl, scene, invalidate } = useThree();
  useEffect(() => {
    const instance = (stage = new Stage(gl, scene, invalidate));
    instance.load().catch((err) => {
      console.error(err);
      ui({ status: String(err) });
    });
    const timer = setInterval(() => {
      if (state().ui.auto) invalidate();
    }, 130);
    return () => {
      clearInterval(timer);
      instance.dispose();
    };
  }, []);
  useFrame((_, dt) => stage?.frame(dt), 1);
  return null;
}
function Frame() {
  const ref = useRef<HTMLDivElement>(null);
  const { doc: d, ui: u } = useStudio();
  const [w, set] = useState(500);
  useEffect(() => {
    const observer = new ResizeObserver(([r]) =>
      set(
        Math.min(
          r.contentRect.width,
          (r.contentRect.height * d.out.w) / d.out.h,
        ),
      ),
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [d.out]);
  return (
    <div className="space" ref={ref}>
      <div
        className="frame"
        style={{ width: w, aspectRatio: d.out.w / d.out.h }}
      >
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          gl={{ antialias: true, alpha: true, preserveDrawingBuffer: false }}
        >
          <View />
        </Canvas>
        {u.thirds && <div className="thirds" />}
        {u.safe && <div className="safe" />}
        {!u.tris && <div className="loading">{u.status}</div>}
      </div>
    </div>
  );
}

export { Frame, stage };
