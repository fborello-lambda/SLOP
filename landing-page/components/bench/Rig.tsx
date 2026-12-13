"use client";

import { useBench } from "./BenchProvider";
import { usePressable } from "./usePressable";

/** The controls under the drawing: the button, the reset button, and the two numbers to compare. */
export function Rig() {
  const { v, keyDown, keyUp, reboot } = useBench();
  const press = usePressable<HTMLButtonElement>(keyDown, keyUp);
  return (
    <div className="rig">
      <div>
        <span className="k" id="k-btn">Button</span>
        <button className={v.key ? "rigbtn down" : v.presses ? "rigbtn" : "rigbtn hint"} id="in-btn" type="button" aria-labelledby="k-btn in-btn" {...press}>Press</button>
      </div>
      <div>
        <span className="k" id="k-en">Reset<span className="opt">&nbsp;(EN)</span></span>
        <button className={v.off ? "rigbtn down" : "rigbtn"} id="in-reset" type="button" aria-labelledby="k-en in-reset" onClick={reboot}>Reboot</button>
      </div>
      <div>
        <span className="k" id="k-presses">Presses</span>
        <output className="num" id="o-presses" aria-labelledby="k-presses">{v.presses}</output>
      </div>
      <div>
        <span className="k" id="k-count">Count</span>
        <output className={v.bug ? "num bad" : "num"} id="o-count" aria-labelledby="k-count">{v.count}</output>
      </div>
    </div>
  );
}
