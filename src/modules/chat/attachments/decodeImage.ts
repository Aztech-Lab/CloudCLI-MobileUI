/**
 * [local] Decodes an attached picture through an <img>: it applies the EXIF orientation
 * (Safari 13.1+, Chrome 81+), so what gets drawn from it is already upright, and Safari decodes
 * HEIC there. Null when the browser cannot decode the file. Draws the composer's thumbnail
 * (attachmentThumbnail).
 */
export const decodeImage = async (file: File): Promise<HTMLImageElement | null> => {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  const decoded = await image.decode().then(() => true, () => false);
  URL.revokeObjectURL(url);
  return decoded ? image : null;
};
