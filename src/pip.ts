// Camera picture-in-picture (design section 6.1): an <iframe> of the raw camera
// stream at the top right. Key c or the close button minimizes it to a small
// camera button, and a click on that button restores it. The page draws nothing
// on top of the camera image, except the close button and "camera lost". It
// says "camera lost" only while the camera server does not answer. The camera
// does not come from the stack, so its picture goes on when the stack is lost.

const PROBE_TIMEOUT_MS = 3000;
const PROBE_RETRY_MS = 5000;

export class CameraPip {
  private box = document.getElementById("pip") as HTMLElement;
  private frame = document.getElementById("pip-frame") as HTMLIFrameElement;
  private lostEl = document.getElementById("pip-lost") as HTMLElement;
  private minEl = document.getElementById("pip-min") as HTMLElement;
  private closeEl = document.getElementById("pip-close") as HTMLElement;
  private url = "";
  private reachable = false;
  private minimized = false;

  constructor() {
    this.closeEl.addEventListener("click", () => this.toggleMinimized());
    this.minEl.addEventListener("click", () => this.toggleMinimized());
  }

  start(url: string): void {
    this.url = url;
    this.render();
    if (url) this.probe();
  }

  toggleMinimized(): void {
    this.minimized = !this.minimized;
    this.render();
  }

  // Load the iframe only once the camera server answers. A dead port would
  // otherwise show the browser's error page inside the PiP.
  private probe(): void {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    fetch(this.url, { mode: "no-cors", cache: "no-store", signal: ctrl.signal })
      .then(() => {
        clearTimeout(timer);
        ctrl.abort(); // headers are enough; do not download a stream body
        this.reachable = true;
        this.frame.src = this.url;
        this.render();
      })
      .catch(() => {
        clearTimeout(timer);
        setTimeout(() => this.probe(), PROBE_RETRY_MS);
      });
  }

  private render(): void {
    this.box.hidden = this.minimized;
    this.minEl.hidden = !this.minimized;
    this.lostEl.hidden = this.reachable;
    this.frame.hidden = !this.reachable;
    this.box.classList.toggle("lost", !this.reachable);
  }
}
