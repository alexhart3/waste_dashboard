import test from "node:test";
import assert from "node:assert/strict";
import { compressPickupPhoto } from "../compressPhoto.ts";

function imageBrowser(t, { sizes = [200_000], decodeFails = false } = {}) {
    const originalImage = globalThis.Image;
    const originalDocument = globalThis.document;
    const draws = [];
    let encodes = 0;
    globalThis.Image = class {
        naturalWidth = 6000;
        naturalHeight = 4000;
        async decode() { if (decodeFails) throw new Error("invalid image"); }
    };
    const canvas = {
        width: 0, height: 0,
        getContext: () => ({
            fillRect() {},
            drawImage(_image, _x, _y, width, height) { draws.push([width, height]); },
        }),
        toBlob(callback, type) {
            const size = sizes[Math.min(encodes++, sizes.length - 1)];
            callback(new Blob([new Uint8Array(size)], { type }));
        },
    };
    globalThis.document = { createElement: () => canvas };
    const revoke = t.mock.method(URL, "revokeObjectURL");
    t.after(() => {
        if (originalImage === undefined) delete globalThis.Image; else globalThis.Image = originalImage;
        if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
    });
    return { draws, revoke, encodes: () => encodes };
}

test("large source photos become bounded JPEGs; aspect ratio and retry caching are preserved", async (t) => {
    const browser = imageBrowser(t, { sizes: [2_000_000, 1_000_000] });
    const original = new File([new Uint8Array(10 * 1024 * 1024)], "camera.png", { type: "image/png" });
    const result = await compressPickupPhoto(original);
    assert.equal(result.type, "image/jpeg");
    assert.equal(result.name, "camera.jpg");
    assert.equal(result.size, 1_000_000);
    assert.deepEqual(browser.draws, [[1600, 1067], [1200, 800]]);
    assert.equal(await compressPickupPhoto(original), result);
    assert.equal(browser.encodes(), 2);
    assert.equal(browser.revoke.mock.callCount(), 1);
});

test("unsupported formats and selections over 25 MB fail before image processing", async (t) => {
    const browser = imageBrowser(t);
    await assert.rejects(compressPickupPhoto(new File(["svg"], "photo.svg", { type: "image/svg+xml" })), /JPG/);
    await assert.rejects(compressPickupPhoto(new File([new Uint8Array(25 * 1024 * 1024 + 1)], "photo.jpg", { type: "image/jpeg" })), /25 MB/);
    assert.equal(browser.encodes(), 0);
});

test("invalid images release their local object URL and can be retried", async (t) => {
    const browser = imageBrowser(t, { decodeFails: true });
    const photo = new File(["invalid"], "photo.jpg", { type: "image/jpeg" });
    await assert.rejects(compressPickupPhoto(photo), /could not be opened/);
    await assert.rejects(compressPickupPhoto(photo), /could not be opened/);
    assert.equal(browser.revoke.mock.callCount(), 2);
});

test("compression never returns a file over the API limit and terminates after bounded attempts", async (t) => {
    const browser = imageBrowser(t, { sizes: [4 * 1024 * 1024] });
    await assert.rejects(compressPickupPhoto(new File(["image"], "photo.jpg", { type: "image/jpeg" })), /compressed enough/);
    assert.equal(browser.encodes(), 4);
    assert.equal(browser.revoke.mock.callCount(), 1);
});
