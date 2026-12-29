// Which build this is, for Settings. apps-release/release (uni-ops) writes build.json; in a checkout it stays empty.
// This file is the same in every app: change it in uni-ops/apps-release/app/, then copy it. The release refuses one that differs.
import build from "./build.json";

export const about = (app: string) => (build.commit ? `${app} ${build.version} · ${build.commit} · built ${build.built}` : `${app}, a development build`);
