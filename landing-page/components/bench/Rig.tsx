"use client";

import type { CSSProperties } from "react";
import { DARK } from "@/lib/sim";
import { useBench } from "./BenchProvider";
import { usePressable } from "./usePressable";

/** Where a threshold sits on a scale, from 0 to 1. */
const at = (p: number) => ({ "--p": p }) as CSSProperties;

/** The controls under the diagram: two sliders for the sensors, the key and the reset button. */
export function Rig() {
  const { v, setLight, setTemp, keyDown, keyUp, reboot } = useBench();
  const press = usePressable<HTMLButtonElement>(keyDown, keyUp);
  return (
    <div className="rig">
      <div>
        <label htmlFor="in-light">Light <output id="o-light" htmlFor="in-light" aria-live="off">{v.light}</output></label>
        <div className="scale">
          <div className="ticks" />
          <div className="mark-at left" style={at(0.0736)}><span id="m-night">night &lt; 300</span></div>
          <input
            id="in-light" type="range" min={0} max={4075} step={25} value={v.light}
            aria-describedby="m-night" aria-valuetext={`${v.light}, ${v.light < DARK ? "dark" : "light"}`}
            onChange={(e) => setLight(Number(e.target.value))}
          />
        </div>
      </div>
      <div>
        <label htmlFor="in-temp">Temp <output id="o-temp" htmlFor="in-temp" aria-live="off">{`${v.temp} °C`}</output></label>
        <div className="scale">
          <div className="ticks" />
          <div className="mark-at" style={at(0.6667)}><span id="m-alarm">alarm &gt; 60</span></div>
          <input
            id="in-temp" type="range" min={20} max={80} step={1} value={v.temp}
            aria-describedby="m-alarm" aria-valuetext={`${v.temp} °C`}
            onChange={(e) => setTemp(Number(e.target.value))}
          />
        </div>
      </div>
      <div>
        <span className="k" id="k-key">Key</span>
        <button className={v.key ? "rigbtn down" : "rigbtn"} id="in-key" type="button" aria-labelledby="k-key in-key" {...press}>Press</button>
      </div>
      <div>
        <span className="k" id="k-en">Reset</span>
        <button className={v.bug2 ? "rigbtn hint" : "rigbtn"} id="in-reset" type="button" aria-labelledby="k-en in-reset" onClick={reboot}>Reboot</button>
      </div>
    </div>
  );
}
