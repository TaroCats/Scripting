# 360° Video

Open the example and choose a local monoscopic equirectangular video with a 2:1 frame. The example uses the system playback backend. Tap Play and drag the picture to look around. The direction buttons move the same view, including while paused. Tap Face forward to restore the starting direction.

The example maps the controller's video onto the inside of a RealityKit sphere and keeps the camera at the center. Open the video before creating its material. Use a single RealityKit surface for the controller. Release it before mounting a VideoPlaybackView or entering picture-in-picture. Dispose of the scene and controller when the page closes.

The example is for 2:1 SDR video on a device that supports RealityKit video materials. Choose a source with the correct projection. Stereo and cubemap sources need a different projection.
