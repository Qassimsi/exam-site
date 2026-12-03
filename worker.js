// Runs Python (Pyodide) off the main thread so an infinite loop can be killed.
// input() behaves exactly like the official grader: reads one line, never echoes the prompt.
let pyodide = null;

const SETUP = `
import sys, io, builtins, traceback

def __exam_run(src, stdin_text):
    out = io.StringIO()
    inp = io.StringIO(stdin_text)
    def _input(prompt=""):
        line = inp.readline()
        if not line:
            raise EOFError("EOF when reading a line")
        return line.rstrip("\\r\\n")
    saved = (sys.stdout, sys.stderr, sys.stdin, builtins.input)
    sys.stdout, sys.stderr, sys.stdin, builtins.input = out, io.StringIO(), inp, _input
    err = ""
    try:
        exec(compile(src, "<student>", "exec"), {"__name__": "__main__", "__builtins__": builtins})
    except SystemExit:
        pass
    except BaseException as e:
        frames = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == "<student>"]
        where = ("Line %d: " % frames[-1].lineno) if frames else ""
        err = where + "".join(traceback.format_exception_only(type(e), e)).strip()
    finally:
        sys.stdout, sys.stderr, sys.stdin, builtins.input = saved
    return [out.getvalue()[:65536], err]
`;

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      importScripts(msg.base + "pyodide.js");
      pyodide = await loadPyodide({ indexURL: msg.base });
      pyodide.runPython(SETUP);
      self.postMessage({ type: "ready" });
    } else if (msg.type === "run") {
      const fn = pyodide.globals.get("__exam_run");
      const res = fn(msg.code, msg.stdin);
      const [out, err] = res.toJs();
      res.destroy();
      fn.destroy();
      self.postMessage({ type: "result", id: msg.id, out, err });
    }
  } catch (err) {
    self.postMessage({ type: msg.type === "init" ? "init_error" : "result", id: msg.id, out: "", err: String(err) });
  }
};
