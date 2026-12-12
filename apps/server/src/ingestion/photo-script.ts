/**
 * Turns photos of a letter into a PDF for text recognition (#26), run as
 * `python3 -I -c <script> <output> <max pixels> <max side> <max PDF bytes>
 * <photo> <rotation> …`.
 *
 * Every page is decoded by Pillow (JPEG, PNG and WebP only) and written anew
 * as a plain JPEG: no EXIF, GPS, XMP, ICC profile or comment of the photo
 * reaches the PDF, and with it the analysis. Before that, the page is turned
 * upright by its EXIF orientation and the household's rotation, and its skew
 * is corrected. Too small or blurred pages are counted for the warning
 * "Qualität unsicher". If the pages together would exceed the size the
 * analysis accepts, they are written again smaller.
 *
 * Exit codes: 0 done (prints {"small": n, "blurry": n}), 3 a photo has too
 * many pixels, 4 a photo cannot be read, 5 Pillow or img2pdf is missing,
 * 6 the pages cannot be made small enough for the analysis, 7 too little
 * memory to read a photo (temporary, like any other unexpected code).
 */
export const photoToPdfScript = String.raw`
import io, json, resource, sys, warnings

def fail(code):
    sys.exit(code)

# A decoded photo needs a few hundred megabytes at most; more is an attack.
try:
    resource.setrlimit(resource.RLIMIT_AS, (3 << 30, 3 << 30))
except (ValueError, OSError):
    pass

try:
    from PIL import Image, ImageFilter, ImageMath, ImageOps, ImageStat
    import img2pdf
except ImportError:
    fail(5)

output = sys.argv[1]
max_pixels = int(sys.argv[2])
max_side = int(sys.argv[3])
max_pdf_bytes = int(sys.argv[4])
photos = sys.argv[5:]
Image.MAX_IMAGE_PIXELS = max_pixels
warnings.simplefilter('error', Image.DecompressionBombWarning)

LAPLACE = ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], 4, 128)
A4_WIDTH_INCHES = 210 / 25.4
SMALL_SIDE = 1000
BLURRY_BELOW = 30
EDGE_FLOOR = 8
# About 300 dpi on A4: plenty for text recognition.
LONG_SIDE = 3508
QUALITY = 85


def deskew_angle(gray):
    # Text lines give the sharpest row profile when they run horizontally.
    sample = gray.copy()
    sample.thumbnail((1000, 1000))
    ink = sample.point(lambda value: 255 if value < 128 else 0)

    def score(angle):
        turned = ink.rotate(angle, resample=Image.NEAREST, fillcolor=0)
        rows = turned.resize((1, turned.size[1]), Image.BOX)
        return ImageStat.Stat(rows).var[0]

    straight = score(0)
    best_angle, best = 0.0, straight
    for step in range(-20, 21):
        angle = step / 2
        if angle == 0:
            continue
        value = score(angle)
        if value > best:
            best_angle, best = angle, value
    # Only a clear improvement counts; a blurred page has no profile.
    return best_angle if best > straight * 1.15 else 0.0


def sharpness(gray):
    # Edge strength at a fixed scale (about 150 dpi for A4), judged on the
    # edges only, so a page with little text counts as much as a full one:
    # the weakest of the strongest tenth of all edge pixels. Sharp text
    # reaches about 90; below 30 text recognition starts to fail. None: no
    # edges at all (an empty page, or too blurred to show any).
    sample = gray.copy()
    sample.thumbnail((1240, 1240))
    sample = ImageOps.autocontrast(sample)
    edges = sample.filter(LAPLACE)
    # The filter leaves the outermost pixels as they were; they are no edges.
    histogram = edges.crop((2, 2, edges.size[0] - 2, edges.size[1] - 2)).histogram()
    strength = [0] * 129
    for value, count in enumerate(histogram):
        strength[min(abs(value - 128), 128)] += count
    edge_pixels = sum(strength[EDGE_FLOOR:])
    if edge_pixels < sample.size[0] * sample.size[1] * 0.0005:
        return None
    wanted = edge_pixels * 0.1
    seen = 0
    for value in range(128, EDGE_FLOOR - 1, -1):
        seen += strength[value]
        if seen >= wanted:
            return value
    return None


def encode(page, quality):
    # Pages are as wide as A4; the height follows the photo.
    dpi = max(36, round(page.size[0] / A4_WIDTH_INCHES))
    data = io.BytesIO()
    page.save(data, 'JPEG', quality=quality, dpi=(dpi, dpi))
    return data.getvalue()


pages = []
small = 0
blurry = 0
for path, rotation in zip(photos[0::2], photos[1::2]):
    try:
        with Image.open(path, formats=['JPEG', 'PNG', 'WEBP']) as image:
            width, height = image.size
            if (
                width < 1
                or height < 1
                or width > max_side
                or height > max_side
                or width * height > max_pixels
            ):
                fail(3)
            # Many phone JPEGs carry a second picture (MPF, e.g. an HDR gain
            # map); Pillow opens them as MPO. The first picture is the photo.
            # Animated PNG and WebP are no letters.
            if image.format == 'MPO':
                image.seek(0)
            elif getattr(image, 'n_frames', 1) != 1:
                fail(4)
            image.load()
            page = ImageOps.exif_transpose(image)
            # Judged by the photo as taken; everything after works on a page
            # of about 300 dpi, which keeps time and memory low.
            too_small = min(page.size) < SMALL_SIDE
            page.thumbnail((LONG_SIDE, LONG_SIDE))
    except MemoryError:
        # Too little memory right now: worth another attempt, unlike a photo
        # that is too large by its own measure.
        fail(7)
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        fail(3)
    except Exception:
        fail(4)

    turn = int(rotation)
    if turn:
        page = page.rotate(-turn, expand=True)
    if page.mode.startswith('I'):
        # 16-bit grey: scaled down to 8 bits instead of cut off at white.
        clear = page.info.get('transparency')
        wide = page.convert('I')
        page = wide.point(lambda value: value / 256).convert('L')
        if isinstance(clear, int):
            # The transparent grey value, found before scaling (other values
            # may scale to the same grey), shows white paper.
            if hasattr(ImageMath, 'lambda_eval'):
                hit = ImageMath.lambda_eval(
                    lambda args: args['equal'](args['a'], clear), a=wide
                )
            else:
                hit = ImageMath.eval('equal(a, clear)', a=wide, clear=clear)
            mask = hit.point(lambda value: value * 255).convert('L')
            page = Image.composite(Image.new('L', page.size, 255), page, mask)
    elif page.mode in ('RGBA', 'LA', 'PA', 'P') or 'transparency' in page.info:
        rgba = page.convert('RGBA')
        page = Image.new('RGB', rgba.size, (255, 255, 255))
        page.paste(rgba, mask=rgba.getchannel('A'))
    elif page.mode not in ('L', 'RGB'):
        page = page.convert('RGB')

    gray = page.convert('L')
    angle = deskew_angle(gray)
    if angle:
        fill = 255 if page.mode == 'L' else (255, 255, 255)
        page = page.rotate(angle, resample=Image.BICUBIC, expand=True, fillcolor=fill)
        gray = page.convert('L')
    if too_small:
        small += 1
    else:
        sharp = sharpness(gray)
        if sharp is None or sharp < BLURRY_BELOW:
            blurry += 1

    # Straightening may have made the page a little larger.
    page.thumbnail((LONG_SIDE, LONG_SIDE))
    # Nothing of the photo's metadata (e.g. a comment) is written again.
    page.info = {}
    pages.append(encode(page, QUALITY))

if not pages:
    fail(4)
# The analysis accepts PDFs up to a fixed size. Pages that are too large
# together are written again from their plain copies, smaller each round.
for _ in range(6):
    total = sum(len(page) for page in pages)
    if total <= max_pdf_bytes:
        break
    factor = min(0.9, (max_pdf_bytes / total) ** 0.5 * 0.9)
    smaller = []
    for data in pages:
        with Image.open(io.BytesIO(data), formats=['JPEG']) as page:
            page.load()
            page = page.resize(
                (max(1, round(page.size[0] * factor)), max(1, round(page.size[1] * factor))),
                Image.LANCZOS,
            )
        smaller.append(encode(page, 75))
    pages = smaller
if sum(len(page) for page in pages) > max_pdf_bytes:
    fail(6)

with open(output, 'xb') as target:
    target.write(img2pdf.convert(pages, nodate=True))
print(json.dumps({'small': small, 'blurry': blurry}))
`
