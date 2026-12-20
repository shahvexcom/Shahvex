"use client";

import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FiChevronLeft, FiChevronRight } from "react-icons/fi";
import styles from "./page.module.css";

export function ReadyCarousel({label,children,kpis = false}: {label:string; children:ReactNode; kpis?:boolean}) {
  const id = useId();
  const track = useRef<HTMLDivElement>(null);
  const [edges,setEdges] = useState({previous:false,next:false});
  const count = Children.count(children);
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    const measure = () => {
      const previous = element.scrollLeft > 2;
      const next = element.scrollWidth - element.clientWidth - element.scrollLeft > 2 && element.clientWidth > 0;
      setEdges(old => old.previous === previous && old.next === next ? old : {previous,next});
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.addEventListener("scroll",measure,{passive:true});
    measure();
    return () => {observer.disconnect(); element.removeEventListener("scroll",measure);};
  },[count]);
  function move(direction:number) {
    const element = track.current;
    if (!element) return;
    const first = kpis ? element.firstElementChild?.firstElementChild : element.firstElementChild;
    if (!first) return;
    const next = first.nextElementSibling;
    const distance = next ? next.getBoundingClientRect().left - first.getBoundingClientRect().left : first.getBoundingClientRect().width;
    element.scrollBy({left:direction*distance,behavior:matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
  }
  return <div className={styles.carouselShell}>
    {(edges.previous || edges.next) && <div className={styles.carouselNav}>
      <button className="admin-outline" type="button" aria-controls={id} aria-label={`Previous ${label}`} disabled={!edges.previous} onClick={()=>move(-1)}><FiChevronLeft /></button>
      <button className="admin-outline" type="button" aria-controls={id} aria-label={`Next ${label}`} disabled={!edges.next} onClick={()=>move(1)}><FiChevronRight /></button>
    </div>}
    <div id={id} ref={track} className={kpis ? styles.kpiTrack : styles.carousel} role="region" aria-label={label}
      tabIndex={edges.previous || edges.next ? 0 : undefined}>{children}</div>
  </div>;
}

export function agentStatusPriority(state: string) {
  const normalized = state.toUpperCase();
  return normalized === "BUSY" ? 0 : normalized === "READY" ? 1 : 2;
}

export function AgentStatus({state,label}:{state:string;label?:string}) {
  const normalized = state.toUpperCase();
  const labels: Record<string,string> = {BUSY:"ON CALL",DISABLED:"INACTIVE",INACTIVE:"INACTIVE",READY:"READY",OFFLINE:"OFFLINE",ERROR:"ERROR"};
  return <strong className={styles.statePill} data-state={normalized}>{label ?? labels[normalized] ?? state}</strong>;
}
