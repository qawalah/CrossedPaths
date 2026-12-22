import { useCallback, useEffect, useRef } from "react";
import { confirm } from "./confirm";

/** While `busy`, leaving the screen (Close, Back, swipe) asks first and then calls `onStop`.
 *  Returns a function to call just before leaving on purpose. */
export function useStopGuard(navigation, busy, onStop, question) {
  const free = useRef(false);
  const stop = useRef(onStop);
  stop.current = onStop;
  useEffect(() => {
    if (!busy) return;
    free.current = false;
    let gone = false;
    const off = navigation.addListener("beforeRemove", async (e) => {
      if (free.current) return;
      e.preventDefault();
      if (!(await confirm(question, "Nothing is added to your timelines.", "Stop"))) return;
      free.current = true;
      stop.current();
      if (!gone) navigation.dispatch(e.data.action);
    });
    return () => {
      gone = true;
      off();
    };
  }, [busy, navigation, question]);
  return useCallback(() => {
    free.current = true;
  }, []);
}
