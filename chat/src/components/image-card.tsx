import { Download, LoaderCircle, RotateCcw } from "lucide-react";
import type { ImageJob, PictureRequest } from "@/lib/image-jobs";

const PICTURE_FILE_NAME = "kiddo-picture.png";

export function ImageCard({ picture, job, onRetry }: { picture: PictureRequest; job: ImageJob | undefined; onRetry: () => void }) {
  const status = job?.status ?? "submitting";
  return <figure className={`image-card ${status}`} aria-busy={status !== "done" && status !== "failed"}>
    {job?.status === "done"
      ? <img className="image-card-picture" src={job.image} width={picture.width} height={picture.height} alt={picture.prompt}/>
      : <div className="image-card-placeholder" style={{ aspectRatio: `${picture.width} / ${picture.height}` }} role={status === "failed" ? "alert" : "status"}>
        {status === "failed"
          ? <><p>The picture couldn’t be drawn.</p><button type="button" className="secondary-button" onClick={onRetry}><RotateCcw size={14}/><span>Try again</span></button></>
          : <p><LoaderCircle size={16} className="spin" aria-hidden="true"/>{status === "drawing" ? "Drawing" : "Waiting for GPU"}</p>}
      </div>}
    <figcaption>
      {job?.status === "done" && <a className="image-card-download" href={job.image} download={PICTURE_FILE_NAME}><Download size={14}/><span>Download</span></a>}
      <details><summary>Prompt</summary><p>{picture.prompt}</p></details>
    </figcaption>
  </figure>;
}
