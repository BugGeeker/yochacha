import {
  profileImageUrl,
  type Photo,
  type PhotoEdit,
} from "@yochacha/api-client";

export type Picture = Pick<Photo, "x" | "y" | "zoom"> & {
  src: string;
  file?: File;
};
export type Slot = "avatar" | "background";
export function picture(
  photo?: Photo | null,
  small = false,
): Picture | undefined {
  if (!photo) return;
  const { id, x, y, zoom } = photo;
  return {
    src: profileImageUrl({ id, query: small ? { small: true } : undefined }),
    x,
    y,
    zoom,
  };
}
export function position(photo: Pick<Picture, "x" | "y" | "zoom">) {
  const point = photo.x + "% " + photo.y + "%";
  return {
    objectPosition: point,
    transformOrigin: point,
    scale: String(photo.zoom / 100),
  };
}

export function changed(photo: Picture | undefined, saved?: Photo | null) {
  if (!photo || !saved) return !!photo !== !!saved;
  return (
    !!photo.file ||
    photo.x !== saved.x ||
    photo.y !== saved.y ||
    photo.zoom !== saved.zoom
  );
}

export async function change(
  photo: Picture | undefined,
  saved?: Photo | null,
): Promise<PhotoEdit | undefined> {
  if (!changed(photo, saved)) return;
  if (!photo) return { remove: true };
  const { x, y, zoom, file } = photo;
  if (!file) return { x, y, zoom };
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("图片读取失败"));
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.readAsDataURL(file);
  });
  return { x, y, zoom, data };
}
