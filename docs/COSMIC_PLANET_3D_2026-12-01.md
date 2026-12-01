# Cosmic Awakening — interactive planet (TEST only)

Base: 579b5711b58cccc0f13b906f9b50f3255d5c559c, PR #98. User accepted original loading-screen look and requested real spherical rotation by touch or mouse, with automatic spin when idle.

- Existing background, brass ring artwork, satellite motion, diagnostics, retry and sign-out retained.
- Canvas 2D orthographic projection of a three-dimensional unit sphere, deterministic fictional surface texture, fixed lighting and quaternion rotation. No WebGL, remote assets, dependencies, or finance data.
- Pointer capture for a single primary touch/mouse, unlimited rotation over the poles, keyboard arrow support, automatic local-axis spin resumes from the current orientation.
- 160px render buffer, approximately 24 fps cap, bounded texture rows generated across animation frames. Original SVG remains until first successful canvas paint; fallback on context failure, rendering exception or sustained slow frames. Reduced-motion stops idle spin, hidden tabs suspend, unmount cancels all work.
- No changes to App.jsx, database, auth, finance logic, routing, dependencies or existing sync protections relative to previous PR #98.
- Automated visual math and mocked lifecycle tests are not physical browser/device performance tests. Windows/Android acceptance still required, and production release gates remain in force.
