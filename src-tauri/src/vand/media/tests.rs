use super::*;

#[test]
fn local_capture_has_bounded_owner_and_no_paid_audio_path() {
    for bytes in [
        &b""[..],
        b"\0",
        b"\0\x04abc",
        b"\0\x01\xffRIFF1234WAVE",
        b"\0\x01a<svg/>",
    ] {
        assert!(capture_parts(bytes).is_err());
    }
    let (account, kind, data) = capture_parts(b"\0\x03a@xRIFFabcdWAVE").unwrap();
    assert_eq!(account, "a@x");
    assert_eq!(kind, Kind::Audio);
    assert_eq!(data, b"RIFFabcdWAVE");
    assert_eq!(
        capture_parts(b"\0\x01a\xff\xd8\xff").unwrap().1,
        Kind::Image
    );
    // The store still checks the complete file after the envelope is parsed.
    assert!(request(Kind::Audio).validate().is_err());
}

#[test]
fn local_speech_input_is_bounded() {
    assert!(validate_speech(&"音".repeat(1000), "", 1.).is_ok());
    assert!(validate_speech(&"音".repeat(1001), "", 1.).is_err());
    assert!(validate_speech("hello", "name\0other", 1.).is_err());
    assert!(validate_speech("hello", "", f64::NAN).is_err());
    assert!(validate_speech("hello", "", 2.1).is_err());
    assert!(validate_speech(" ", "", 1.).is_err());
}
use std::fs;
use std::io::Cursor;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Sandbox(PathBuf);

impl Sandbox {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target/media-tests")
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }

    fn store(&self, email: &str) -> store::MediaStore {
        store::MediaStore::at_home(self.0.clone(), email).unwrap()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn png() -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(2, 2)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .unwrap();
    buffer.into_inner()
}

fn mp4_box(name: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
    let mut result = ((bytes.len() + 8) as u32).to_be_bytes().to_vec();
    result.extend_from_slice(name);
    result.extend_from_slice(bytes);
    result
}

fn mp4(handler: &[u8; 4]) -> Vec<u8> {
    let mut header = vec![0; 8];
    header.extend_from_slice(handler);
    let mut bytes = mp4_box(b"ftyp", b"isom\0\0\0\0isommp42");
    bytes.extend(mp4_box(
        b"moov",
        &mp4_box(b"trak", &mp4_box(b"mdia", &mp4_box(b"hdlr", &header))),
    ));
    bytes.extend(mp4_box(b"mdat", b"fixture"));
    bytes
}

fn request(kind: Kind) -> MediaRequest {
    MediaRequest {
        group: 15,
        kind,
        model: "test-model".into(),
        audio_options: None,
        video_options: None,
        prompt: "local fixture prompt".into(),
        size: Some("1024x1024".into()),
        resolution: None,
        duration: None,
        aspect_ratio: Some("1:1".into()),
        references: Vec::new(),
    }
}

#[test]
fn ipc_contract_uses_camel_case_and_only_public_asset_fields() {
    let request: MediaRequest = serde_json::from_value(json!({
        "group": 15, "kind": "image", "model": "gpt-image-2", "prompt": "fixture",
        "aspectRatio": "16:9", "references": []
    }))
    .unwrap();
    assert_eq!(request.aspect_ratio.as_deref(), Some("16:9"));
    request.validate().unwrap();
    assert_eq!(
        serde_json::to_value(Submitted {
            task_id: "task-1".into()
        })
        .unwrap(),
        json!({"taskId":"task-1"})
    );
    let result = PollResult::completed(Asset {
        id: "a".repeat(64),
        mime: "image/png".into(),
        bytes: 42,
    });
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        json!({
            "status":"completed", "asset":{"id":"a".repeat(64),"mime":"image/png","bytes":42}
        })
    );
    assert_eq!(
        serde_json::to_value(PollResult::status(Status::Running)).unwrap(),
        json!({"status":"running"})
    );
}

#[test]
fn request_rejects_extra_secret_url_path_and_batch_fields() {
    for (field, value) in [
        ("apiKey", json!("fake-key")),
        ("url", json!("https://example.invalid")),
        ("path", json!("C:\\private")),
        ("n", json!(2)),
    ] {
        let mut body =
            json!({"group":15,"kind":"image","model":"test","prompt":"fixture","references":[]});
        body[field] = value;
        assert!(serde_json::from_value::<MediaRequest>(body).is_err());
    }
}

#[test]
fn single_image_and_video_payload_match_gateway_fields() {
    let image = request(Kind::Image).payload(vec!["data:image/png;base64,fixture".into()]);
    assert_eq!(image["n"], 1);
    assert_eq!(image["aspect_ratio"], "1:1");
    assert_eq!(image["images"][0], "data:image/png;base64,fixture");
    assert!(image.get("group").is_none());
    assert!(image.get("references").is_none());
    let mut video = request(Kind::Video);
    video.duration = Some(8);
    video.resolution = Some("720p".into());
    let body = video.payload(Vec::new());
    assert_eq!(body["duration"], 8);
    assert_eq!(body["resolution"], "720p");
    assert!(body.get("n").is_none());
    assert!(body.get("images").is_none());
}

#[test]
fn video_workflows_serialize_only_documented_upstream_fields() {
    let previous = "https://cdn.example.org/source.mp4?signature=a%2Bb";
    let first = "https://cdn.example.org/first.png";
    let last = "https://cdn.example.org/last.jpg";
    for (request, expected) in [
        (
            json!({"group":15,"kind":"video","model":"muse-video-2.0","prompt":"fixture",
                "duration":4,"aspectRatio":"21:9","references":[],
                "videoOptions":{"mode":"extend","previousVideoUrl":previous}}),
            json!({"model":"muse-video-2.0","prompt":"fixture","duration":4,"aspect_ratio":"21:9","previous_video":previous}),
        ),
        (
            json!({"group":15,"kind":"video","model":"sd14-seedance-2.0-fast","prompt":"fixture",
                "duration":8,"resolution":"720p","references":[],
                "videoOptions":{"mode":"first_last_frame","firstFrameUrl":first,"lastFrameUrl":last}}),
            json!({"model":"sd14-seedance-2.0-fast","prompt":"fixture","duration":8,"resolution":"720p",
                "first_image_url":first,"last_image_url":last}),
        ),
        (
            json!({"group":15,"kind":"video","model":"sd14-seedance-2.0-fast","prompt":"fixture","duration":15,"resolution":"480p",
                "references":[],"videoOptions":{"mode":"first_last_frame","firstFrameUrl":first}}),
            json!({"model":"sd14-seedance-2.0-fast","prompt":"fixture","duration":15,"resolution":"480p","first_image_url":first}),
        ),
    ] {
        let request: MediaRequest = serde_json::from_value(request).unwrap();
        request.validate().unwrap();
        assert_eq!(request.payload(Vec::new()), expected);
    }
}

#[test]
fn video_workflows_reject_conflicting_fields_wrong_models_and_unsafe_urls() {
    let valid = "https://cdn.example.org/frame.png";
    let base = json!({"group":15,"kind":"video","model":"sd14-seedance-2.0-fast","prompt":"fixture",
        "duration":4,"resolution":"720p","references":[],"videoOptions":{"mode":"first_last_frame","firstFrameUrl":valid}});
    for (field, value) in [
        ("kind", json!("image")),
        ("model", json!("grok-imagine-video")),
        ("references", json!(["a".repeat(64)])),
        ("duration", json!(16)),
        ("resolution", json!("1080p")),
    ] {
        let mut input = base.clone();
        input[field] = value;
        let input: MediaRequest = serde_json::from_value(input).unwrap();
        assert_eq!(input.validate(), Err("media_invalid_request"));
    }
    for url in [
        "http://example.org/frame.png",
        "https:///example.org/frame.png",
        "https://@example.org/frame.png",
        "https://user:pass@example.org/frame.png",
        "https://127.0.0.1/frame.png",
        "https://localhost/frame.png",
        "https://[::ffff:127.0.0.1]/frame.png",
        "https://example.org:80/frame.png",
        "https://example.org/frame.png#fragment",
        "https://example.org/frame.png\r\n",
        "data:image/png;base64,fixture",
    ] {
        assert_eq!(
            transport::validate_video_input_url(url),
            Err("media_invalid_request")
        );
    }
    let mut tail_only = base.clone();
    tail_only["videoOptions"] = json!({"mode":"first_last_frame","lastFrameUrl":valid});
    assert!(serde_json::from_value::<MediaRequest>(tail_only).is_err());
    let mut mixed = base;
    mixed["videoOptions"]["previousVideoUrl"] = json!(valid);
    assert!(serde_json::from_value::<MediaRequest>(mixed).is_err());
    for url in ["https://192.168.0.1/source.mp4", "file:///source.mp4"] {
        let input: MediaRequest = serde_json::from_value(json!({"group":15,"kind":"video",
            "model":"muse-video-2.0","prompt":"fixture","duration":5,"references":[],
            "videoOptions":{"mode":"extend","previousVideoUrl":url}}))
        .unwrap();
        assert_eq!(input.validate(), Err("media_invalid_request"));
    }
}

#[test]
fn request_limits_and_malicious_reference_paths_are_enforced() {
    for reference in [
        "../escape",
        "..\\escape",
        "C:\\private.png",
        "file:///private",
        "https://example.invalid/a",
        "A".repeat(64).as_str(),
    ] {
        let mut input = request(Kind::Image);
        input.references.push(reference.into());
        assert_eq!(input.validate(), Err("media_invalid_request"));
    }
    let mut input = request(Kind::Image);
    input.prompt = " ".into();
    assert!(input.validate().is_err());
    input.prompt = "x".repeat(MAX_PROMPT_BYTES + 1);
    assert!(input.validate().is_err());
    input.prompt = "fixture".into();
    input.group = 0;
    assert!(input.validate().is_err());
    input.group = 15;
    input.references = vec!["a".repeat(64); MAX_REFERENCES + 1];
    assert!(input.validate().is_err());
    input.references.clear();
    input.duration = Some(1);
    assert!(input.validate().is_err());
    input.kind = Kind::Video;
    input.validate().unwrap();
    input.duration = Some(61);
    assert!(input.validate().is_err());
    input.duration = None;
    input.aspect_ratio = Some("16:9\nAuthorization".into());
    assert!(input.validate().is_err());
}

#[test]
fn task_ids_are_single_safe_path_segments() {
    assert!(valid_task_id("imgtask_abc-123"));
    for id in [
        "",
        "../id",
        "id/content",
        "%2e%2e",
        "id?key=secret",
        "id#fragment",
        "id\\other",
    ] {
        assert!(!valid_task_id(id));
    }
    assert!(!valid_task_id(&"x".repeat(201)));
}

#[test]
fn actual_image_and_video_receipts_are_parsed() {
    assert_eq!(
        transport::submitted_id(
            &json!({"id":"imgtask_123","task_id":"imgtask_123","status":"processing"})
        ),
        Ok("imgtask_123")
    );
    assert_eq!(
        transport::submitted_id(&json!({"request_id":"video-123"})),
        Ok("video-123")
    );
    assert_eq!(
        transport::submitted_id(&json!({"data":{"id":"video_123","status":"queued"}})),
        Ok("video_123")
    );
    for body in [
        json!({}),
        json!({"id":"../escape"}),
        json!({"id":"one","task_id":"two"}),
        json!({"id":42}),
    ] {
        assert_eq!(
            transport::submitted_id(&body),
            Err("media_submit_uncertain")
        );
    }
}

#[test]
fn task_statuses_and_error_messages_are_sanitized() {
    for (raw, expected) in [
        ("queued", Status::Queued),
        ("pending", Status::Queued),
        ("processing", Status::Running),
        ("in_progress", Status::Running),
        ("completed", Status::Completed),
        ("done", Status::Completed),
        ("failed", Status::Failed),
        ("cancelled", Status::Failed),
        ("expired", Status::Expired),
    ] {
        assert_eq!(
            transport::task_status(&json!({"status": raw})).unwrap(),
            expected
        );
    }
    let body =
        json!({"status":"failed","error":{"message":"private prompt fake-key /private/file"}});
    let result = PollResult::status(transport::task_status(&body).unwrap());
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        json!({"status":"failed","error":"media_task_failed"})
    );
    assert!(transport::task_status(&json!({"status":"unknown"})).is_err());
}

#[test]
fn image_result_requires_one_stored_image() {
    let body = json!({"status":"completed","result":{"data":[{"url":"https://objects.example.invalid/a"}]}});
    assert_eq!(
        transport::image_url(&body),
        Ok("https://objects.example.invalid/a")
    );
    assert_eq!(
        transport::image_url(&json!({"image_url":"https://objects.example.invalid/a"})),
        Ok("https://objects.example.invalid/a")
    );
    for data in [
        json!([]),
        json!([{"url":"a"},{"url":"b"}]),
        json!([{"b64_json":"private"}]),
    ] {
        assert!(transport::image_url(&json!({"result":{"data":data}})).is_err());
    }
}

#[test]
fn download_targets_reject_local_urls_credentials_and_unusual_ports() {
    assert!(
        transport::storage_url("https://objects.example.invalid/a.png?signature=fixture").is_ok()
    );
    for raw in [
        "http://objects.example.invalid/a",
        "file:///private",
        "data:image/png;base64,fixture",
        "https://127.0.0.1/a",
        "https://[::1]/a",
        "https://localhost/a",
        "https://user:pass@objects.example.invalid/a",
        "https://objects.example.invalid:444/a",
        "https://objects.example.invalid/a#fragment",
        "https://objects.example.invalid./a",
    ] {
        assert_eq!(
            transport::storage_url(raw).unwrap_err(),
            "media_unsafe_download"
        );
    }
}

#[test]
fn download_dns_blocks_private_reserved_transition_and_documentation_ips() {
    for ip in [
        "0.0.0.0",
        "10.1.1.1",
        "127.0.0.1",
        "169.254.169.254",
        "172.16.0.1",
        "192.168.1.1",
        "100.100.100.200",
        "192.0.2.1",
        "198.18.1.1",
        "198.51.100.2",
        "203.0.113.1",
        "224.0.0.1",
        "255.255.255.255",
        "::1",
        "::ffff:127.0.0.1",
        "fd00::1",
        "fe80::1",
        "2001:db8::1",
        "2002:7f00:1::",
        "3fff::1",
    ] {
        assert!(!transport::public_ip(ip.parse::<IpAddr>().unwrap()), "{ip}");
    }
    assert!(transport::public_ip("1.1.1.1".parse().unwrap()));
    assert!(transport::public_ip("2606:4700::1111".parse().unwrap()));
}

#[test]
fn raster_validation_uses_content_and_rejects_active_or_unsupported_formats() {
    let bytes = png();
    assert_eq!(store::inspect(&bytes), Ok(("image/png", Kind::Image)));
    for bytes in [
        b"<svg onload='alert(1)'/>".as_slice(),
        b"<html>script</html>",
        b"GIF89a",
        b"RIFFxxxxWEBP",
    ] {
        assert!(store::inspect(bytes).is_err());
    }
    let sandbox = Sandbox::new();
    let misleading = sandbox.0.join("misleading.html");
    fs::write(&misleading, &bytes).unwrap();
    assert_eq!(
        sandbox
            .store("a@example.invalid")
            .import(&misleading)
            .unwrap()
            .mime,
        "image/png"
    );
}

#[test]
fn jpeg_and_webp_are_supported_rasters() {
    let sandbox = Sandbox::new();
    let store = sandbox.store("a@example.invalid");
    for (format, mime) in [
        (image::ImageFormat::Jpeg, "image/jpeg"),
        (image::ImageFormat::WebP, "image/webp"),
    ] {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut bytes, format)
            .unwrap();
        assert_eq!(
            store.save(bytes.get_ref(), Some(Kind::Image)).unwrap().mime,
            mime
        );
    }
}

#[test]
fn image_and_video_sizes_are_bounded_before_decoding() {
    assert_eq!(
        store::inspect(&vec![0; MAX_VIDEO_BYTES + 1]),
        Err("media_too_large")
    );
    let mut image = png();
    image.resize(MAX_IMAGE_BYTES + 1, 0);
    assert_eq!(store::inspect(&image), Err("media_too_large"));
    let sandbox = Sandbox::new();
    let path = sandbox.0.join("large.mp4");
    fs::File::create(&path)
        .unwrap()
        .set_len(MAX_VIDEO_BYTES as u64 + 1)
        .unwrap();
    assert_eq!(
        sandbox
            .store("a@example.invalid")
            .import(&path)
            .unwrap_err(),
        "media_too_large"
    );
}

#[test]
fn mp4_requires_valid_boxes_and_a_video_track() {
    assert_eq!(
        store::inspect(&mp4(b"vide")),
        Ok(("video/mp4", Kind::Video))
    );
    assert!(store::inspect(&mp4(b"soun")).is_err());
    assert!(store::inspect(&mp4_box(b"ftyp", b"isom\0\0\0\0")).is_err());
    let mut truncated = mp4(b"vide");
    truncated.pop();
    assert!(store::inspect(&truncated).is_err());
    let mut overflow = 1u32.to_be_bytes().to_vec();
    overflow.extend_from_slice(b"ftyp");
    overflow.extend_from_slice(&u64::MAX.to_be_bytes());
    assert!(store::inspect(&overflow).is_err());
}

#[test]
fn local_assets_are_isolated_by_exact_account() {
    let sandbox = Sandbox::new();
    let alice = sandbox.store("alice@example.invalid");
    let asset = alice.save(&png(), None).unwrap();
    assert_eq!(alice.read(&asset.id).unwrap().0, asset);
    for email in ["bob@example.invalid", "Alice@example.invalid"] {
        assert_eq!(
            sandbox.store(email).read(&asset.id).unwrap_err(),
            "media_asset_not_found"
        );
    }
    assert!(!fs::read_dir(sandbox.0.join("canvas-media"))
        .unwrap()
        .any(|entry| entry.unwrap().file_name().to_string_lossy().contains('@')));
    assert_eq!(
        alice.read("../private").unwrap_err(),
        "media_invalid_asset_id"
    );
}

#[test]
fn repeated_completion_uses_one_asset_and_one_prompt_free_receipt() {
    let sandbox = Sandbox::new();
    let store = sandbox.store("alice@example.invalid");
    let asset = store
        .save_completed(Kind::Image, "imgtask_fixture", &png())
        .unwrap();
    assert_eq!(
        store
            .save_completed(Kind::Image, "imgtask_fixture", b"not media")
            .unwrap(),
        asset
    );
    assert_eq!(
        store.completed(Kind::Image, "imgtask_fixture").unwrap(),
        Some(asset.clone())
    );
    assert!(store
        .completed(Kind::Video, "imgtask_fixture")
        .unwrap()
        .is_none());
    let account = fs::read_dir(sandbox.0.join("canvas-media"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(fs::read_dir(account.join("assets")).unwrap().count(), 1);
    let receipts: Vec<_> = fs::read_dir(account.join("tasks")).unwrap().collect();
    assert_eq!(receipts.len(), 1);
    let bytes = fs::read(receipts[0].as_ref().unwrap().path()).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        serde_json::to_value(asset).unwrap()
    );
}

#[test]
fn concurrent_completion_publication_is_idempotent() {
    let sandbox = Sandbox::new();
    let store = sandbox.store("alice@example.invalid");
    let bytes = png();
    let workers: Vec<_> = (0..6)
        .map(|_| {
            let store = store.clone();
            let bytes = bytes.clone();
            std::thread::spawn(move || {
                store
                    .save_completed(Kind::Image, "same-task", &bytes)
                    .unwrap()
            })
        })
        .collect();
    let assets: Vec<_> = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect();
    assert!(assets.windows(2).all(|pair| pair[0] == pair[1]));
}

#[test]
fn stored_content_corruption_and_wrong_completion_kind_are_rejected() {
    let sandbox = Sandbox::new();
    let store = sandbox.store("alice@example.invalid");
    assert_eq!(
        store.save(&mp4(b"vide"), Some(Kind::Image)).unwrap_err(),
        "media_invalid_format"
    );
    let asset = store.save(&png(), None).unwrap();
    let account = fs::read_dir(sandbox.0.join("canvas-media"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(account.join("assets").join(&asset.id), b"corrupt").unwrap();
    assert_eq!(store.read(&asset.id).unwrap_err(), "media_asset_corrupt");
}

#[test]
fn references_are_local_rasters_with_a_combined_size_limit() {
    let sandbox = Sandbox::new();
    let store = sandbox.store("alice@example.invalid");
    let image = store.save(&png(), None).unwrap();
    let references = reference_images(&store, &[image.id]).unwrap();
    assert!(references[0].starts_with("data:image/png;base64,"));
    let video = store.save(&mp4(b"vide"), None).unwrap();
    assert_eq!(
        reference_images(&store, &[video.id]).unwrap_err(),
        "media_reference_not_image"
    );
    let mut large = png();
    large.resize(MAX_IMAGE_BYTES / 2 + 1, 0);
    let image = store.save(&large, None).unwrap();
    assert_eq!(
        reference_images(&store, &[image.id.clone(), image.id]).unwrap_err(),
        "media_too_large"
    );
}

#[tokio::test]
async fn native_authorization_ipc_raw_reads_and_queued_read_export_commands() {
    use super::super::{AuthState, Profile, Session, AUTH};
    use chrono::Utc;
    let sandbox = Sandbox::new();
    struct Restore {
        auth: AuthState,
        home: Option<PathBuf>,
    }
    impl Drop for Restore {
        fn drop(&mut self) {
            *AUTH.lock() = std::mem::take(&mut self.auth);
            *store::TEST_HOME.lock() = self.home.take();
        }
    }
    let _restore = Restore {
        auth: std::mem::take(&mut *AUTH.lock()),
        home: store::TEST_HOME.lock().replace(sandbox.0.clone()),
    };
    assert_eq!(
        authorize("alice@example.invalid", None).unwrap_err(),
        "media_unauthorized"
    );
    let expires_at = Utc::now() + chrono::Duration::minutes(5);
    AUTH.lock().session = Some(Session {
        id: uuid::Uuid::new_v4(),
        api_key: "fixture-native-only-key".into(),
        expires_at,
        profile: Profile {
            email: "alice@example.invalid".into(),
            group_id: 15,
            group_name: "media".into(),
            group_ids: vec![15, 12],
            group_names: vec!["media".into(), "grok".into()],
            expires_at: expires_at.to_rfc3339(),
        },
    });
    assert_eq!(
        authorize("alice@example.invalid", Some(15)).unwrap(),
        "fixture-native-only-key"
    );
    assert!(authorize("alice@example.invalid", Some(12)).is_ok());
    assert_eq!(
        authorize("alice@example.invalid", Some(99)).unwrap_err(),
        "media_unauthorized"
    );
    assert_eq!(
        authorize("bob@example.invalid", None).unwrap_err(),
        "media_unauthorized"
    );

    let app = tauri::test::mock_builder()
        .invoke_handler(tauri::generate_handler![
            super::vand_media_submit,
            super::vand_media_poll,
            super::vand_media_import,
            super::vand_media_read,
            super::vand_media_export,
        ])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let bytes = png();
    let asset = sandbox
        .store("alice@example.invalid")
        .save(&bytes, None)
        .unwrap();

    // Occupy both slots, then invoke a history-sized group of actual command
    // handlers. Every read/export must wait instead of returning media_busy.
    let occupied = OPERATIONS.acquire_many(2).await.unwrap();
    let reads: Vec<_> = (0..8)
        .map(|_| {
            let webview = webview.clone();
            let id = asset.id.clone();
            tokio::spawn(async move {
                invoke(
                    &webview,
                    "vand_media_read",
                    json!({"email":"alice@example.invalid","id":id}),
                )
                .await
            })
        })
        .collect();
    let export_view = webview.clone();
    let export = tokio::spawn(async move {
        invoke(
            &export_view,
            "vand_media_export",
            json!({"email":"alice@example.invalid","id":"../invalid"}),
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(75)).await;
    assert!(reads.iter().all(|read| !read.is_finished()));
    assert!(!export.is_finished());
    drop(occupied);
    for read in reads {
        match read.await.unwrap().unwrap() {
            tauri::ipc::InvokeResponseBody::Raw(actual) => assert_eq!(actual, bytes),
            _ => panic!("media read must return raw ArrayBuffer bytes"),
        }
    }
    assert_eq!(
        export.await.unwrap().unwrap_err(),
        json!("media_invalid_asset_id")
    );
    assert_eq!(invoke(&webview, "vand_media_submit", json!({"email":"alice@example.invalid","approvalToken":"unapproved","request":{
        "group":99,"kind":"image","model":"fixture","prompt":"private fixture prompt","references":[]
    }})).await.unwrap_err(), json!("media_unauthorized"));
    assert_eq!(invoke(&webview, "vand_media_submit", json!({"email":"alice@example.invalid","approvalToken":"unapproved","request":{
        "group":15,"kind":"image","model":"fixture","prompt":"private fixture prompt","references":[]
    }})).await.unwrap_err(), json!("media_unapproved"));
    assert_eq!(
        invoke(
            &webview,
            "vand_media_poll",
            json!({
                "email":"alice@example.invalid","kind":"video","taskId":"../invalid"
            })
        )
        .await
        .unwrap_err(),
        json!("media_invalid_task_id")
    );
    assert_eq!(
        invoke(
            &webview,
            "vand_media_import",
            json!({"email":"bob@example.invalid"})
        )
        .await
        .unwrap_err(),
        json!("media_unauthorized")
    );
    assert_eq!(
        invoke(
            &webview,
            "vand_media_read",
            json!({"email":"bob@example.invalid","id":asset.id})
        )
        .await
        .unwrap_err(),
        json!("media_unauthorized")
    );

    let late = account_result("alice@example.invalid", async {
        AUTH.lock().session.as_mut().unwrap().profile.email = "bob@example.invalid".into();
        Ok("private asset bytes")
    })
    .await;
    assert_eq!(late.unwrap_err(), "media_unauthorized");
    AUTH.lock().session.as_mut().unwrap().expires_at = Utc::now() - chrono::Duration::seconds(1);
    assert_eq!(
        authorize("bob@example.invalid", None).unwrap_err(),
        "media_unauthorized"
    );
}

async fn invoke(
    webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    command: &str,
    body: Value,
) -> std::result::Result<tauri::ipc::InvokeResponseBody, Value> {
    let webview = webview.clone();
    let command = command.to_owned();
    tokio::task::spawn_blocking(move || {
        tauri::test::get_ipc_response(
            &webview,
            tauri::webview::InvokeRequest {
                cmd: command,
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.into(),
            },
        )
    })
    .await
    .unwrap()
}

#[test]
fn export_keeps_selected_location_and_requires_matching_safe_extension() {
    let sandbox = Sandbox::new();
    let bytes = png();
    let destination = sandbox.0.join("chosen.png");
    store::export(&destination, "png", &bytes).unwrap();
    assert_eq!(fs::read(&destination).unwrap(), bytes);
    store::export(&destination, "png", b"updated").unwrap();
    assert_eq!(fs::read(&destination).unwrap(), b"updated");
    for path in [
        sandbox.0.join("unsafe.html"),
        sandbox.0.join("missing"),
        sandbox.0.join("stream:unsafe.png"),
    ] {
        assert!(store::export(&path, "png", &bytes).is_err());
    }
    assert!(store::export(std::path::Path::new("relative.png"), "png", &bytes).is_err());
    assert!(!fs::read_dir(&sandbox.0).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with(".part")));
}

#[test]
fn symlinks_in_asset_directories_imports_and_export_destinations_are_rejected() {
    #[cfg(unix)]
    use std::os::unix::fs::symlink;
    let sandbox = Sandbox::new();
    let outside = sandbox.0.join("outside");
    fs::create_dir(&outside).unwrap();
    #[cfg(unix)]
    symlink(&outside, sandbox.0.join("canvas-media")).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_dir(&outside, sandbox.0.join("canvas-media")).unwrap();
    assert_eq!(
        sandbox
            .store("alice@example.invalid")
            .save(&png(), None)
            .unwrap_err(),
        "media_invalid_path"
    );
    let real = outside.join("real.png");
    fs::write(&real, png()).unwrap();
    let link = outside.join("link.png");
    #[cfg(unix)]
    symlink(&real, &link).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&real, &link).unwrap();
    assert_eq!(
        store::export(&link, "png", &png()).unwrap_err(),
        "media_invalid_path"
    );
    assert_eq!(
        sandbox
            .store("alice@example.invalid")
            .import(&link)
            .unwrap_err(),
        "media_invalid_path"
    );
}

#[derive(Debug)]
struct Captured {
    head: String,
    body: Value,
}

enum Reply {
    Http(u16, String),
    Raw(&'static str),
    Drop,
    Partial,
    Timeout,
}

async fn server(
    replies: Vec<Reply>,
    timeout: Duration,
) -> (transport::Gateway, tokio::task::JoinHandle<Vec<Captured>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let gateway = transport::Gateway {
        client: transport::client_builder()
            .no_proxy()
            .timeout(timeout)
            .build()
            .unwrap(),
        base: format!("http://{address}/v1"),
    };
    let worker = tokio::spawn(async move {
        let mut captured = Vec::new();
        for reply in replies {
            let (mut socket, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let mut input = Vec::new();
            let (head_end, length) = loop {
                let mut chunk = [0; 4096];
                let count = socket.read(&mut chunk).await.unwrap();
                assert!(count > 0);
                input.extend_from_slice(&chunk[..count]);
                if let Some(position) = input.windows(4).position(|bytes| bytes == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&input[..position]).to_ascii_lowercase();
                    let length = header
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length: "))
                        .and_then(|value| value.parse::<usize>().ok())
                        .unwrap_or(0);
                    if input.len() >= position + 4 + length {
                        break (position + 4, length);
                    }
                }
            };
            captured.push(Captured {
                head: String::from_utf8(input[..head_end].to_vec()).unwrap(),
                body: serde_json::from_slice(&input[head_end..head_end + length])
                    .unwrap_or(Value::Null),
            });
            match reply {
                Reply::Http(status, body) => {
                    let output = format!("HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    socket.write_all(output.as_bytes()).await.unwrap();
                }
                Reply::Drop => {}
                Reply::Raw(raw) => {
                    socket.write_all(raw.as_bytes()).await.unwrap();
                }
                Reply::Timeout => {
                    tokio::time::sleep(Duration::from_millis(450)).await;
                }
                Reply::Partial => {
                    socket.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"id\":").await.unwrap();
                }
            }
        }
        // The listener remains open long enough to expose any transport retry.
        if tokio::time::timeout(Duration::from_millis(150), listener.accept())
            .await
            .is_ok()
        {
            panic!("an unexpected retry was sent");
        }
        captured
    });
    (gateway, worker)
}

#[tokio::test]
async fn submits_use_only_fixed_group_routes_and_send_once() {
    let replies = vec![
        Reply::Http(
            202,
            json!({"id":"imgtask_1","task_id":"imgtask_1"}).to_string(),
        ),
        Reply::Http(202, json!({"task_id":"imgtask_2"}).to_string()),
        Reply::Http(200, json!({"request_id":"video_1"}).to_string()),
    ];
    let (gateway, worker) = server(replies, Duration::from_secs(2)).await;
    for (kind, references, expected) in [
        (Kind::Image, false, "imgtask_1"),
        (Kind::Image, true, "imgtask_2"),
        (Kind::Video, true, "video_1"),
    ] {
        assert_eq!(
            gateway
                .submit(
                    "fixture-device-key",
                    15,
                    kind,
                    references,
                    &request(kind).payload(Vec::new())
                )
                .await
                .unwrap(),
            expected
        );
    }
    let requests = worker.await.unwrap();
    for (request, path) in
        requests
            .iter()
            .zip(["images/generations/async", "images/edits/async", "videos"])
    {
        assert!(request
            .head
            .starts_with(&format!("POST /v1/vand/groups/15/{path} HTTP/1.1")));
        assert!(request
            .head
            .to_ascii_lowercase()
            .contains("authorization: bearer fixture-device-key"));
        assert!(request.body.get("api_key").is_none());
    }
}

#[tokio::test]
async fn video_workflow_posts_to_the_authorized_group_route() {
    let source = "https://cdn.example.org/source.mp4?signature=a%2Bb";
    let input: MediaRequest = serde_json::from_value(json!({"group":15,"kind":"video",
        "model":"muse-video-2.0","prompt":"fixture","duration":10,"references":[],
        "videoOptions":{"mode":"extend","previousVideoUrl":source}}))
    .unwrap();
    input.validate().unwrap();
    let (gateway, worker) = server(
        vec![Reply::Http(
            200,
            json!({"task_id":"video_1","status":"queued"}).to_string(),
        )],
        Duration::from_secs(2),
    )
    .await;
    let task = gateway
        .submit(
            "fixture-device-key",
            input.group,
            input.kind,
            false,
            &input.payload(vec![]),
        )
        .await
        .unwrap();
    assert_eq!(task, "video_1");
    let requests = worker.await.unwrap();
    assert!(requests[0]
        .head
        .starts_with("POST /v1/vand/groups/15/videos HTTP/1.1"));
    assert_eq!(
        requests[0].body,
        json!({"model":"muse-video-2.0","prompt":"fixture","duration":10,"previous_video":source})
    );
}

#[tokio::test]
async fn audio_contracts_bind_group_and_keep_accepted_timeout() {
    let speech = json!({"group":15,"kind":"audio","model":"muse-tts","prompt":"sample",
        "audioOptions":{"voice":"fable","format":"wav"},"references":[]});
    let music = json!({"group":15,"kind":"music","model":"suno-v6-mini","prompt":"test",
        "audioOptions":{"instrumental":true},"references":[]});
    for body in [&speech, &music] {
        for (key, bad) in [
            ("group", json!(35)),
            ("references", json!(["a".repeat(64)])),
            ("duration", json!(6)),
            ("audioOptions", json!({"voice":"unknown"})),
            ("model", json!("suno-cover-audio")),
            ("prompt", json!("a".repeat(3001))),
        ] {
            let mut invalid = body.clone();
            invalid[key] = bad;
            assert!(serde_json::from_value::<MediaRequest>(invalid)
                .unwrap()
                .validate()
                .is_err());
        }
    }
    let receipt = json!({"object":"audio.task","id":"server_1","type":"speech","status":"queued"});
    let music_receipt =
        json!({"object":"audio.task","id":"music_1","type":"music","status":"running"});
    assert_eq!(
        transport::audio_id(&receipt, Kind::Music),
        Err("media_protocol")
    );
    assert_eq!(
        transport::audio_id(&json!({"id":"music_1"}), Kind::Music),
        Err("media_protocol")
    );
    let (gateway, worker) = server(
        vec![
            Reply::Http(504, receipt.to_string()),
            Reply::Http(200, music_receipt.to_string()),
            Reply::Http(200, receipt.to_string()),
            Reply::Http(200, music_receipt.to_string()),
        ],
        Duration::from_secs(5),
    )
    .await;
    for (value, id) in [(speech, "server_1"), (music, "music_1")] {
        let r: MediaRequest = serde_json::from_value(value).unwrap();
        r.validate().unwrap();
        assert_eq!(
            gateway
                .submit("fixture", 15, r.kind, false, &r.payload(vec![]))
                .await
                .unwrap(),
            id
        );
    }
    gateway
        .poll("fixture", Kind::Audio, "server_1")
        .await
        .unwrap();
    gateway
        .poll("fixture", Kind::Music, "music_1")
        .await
        .unwrap();
    let requests = worker.await.unwrap();
    assert_eq!(requests.len(), 4);
    assert!(requests[0]
        .head
        .starts_with("POST /v1/vand/groups/15/audio/speech "));
    assert!(requests[1]
        .head
        .starts_with("POST /v1/vand/groups/15/music "));
    let keys: Vec<_> = requests
        .iter()
        .take(2)
        .map(|r| {
            let head = r.head.to_ascii_lowercase();
            let key = head
                .lines()
                .find_map(|line| line.strip_prefix("idempotency-key: "))
                .unwrap();
            uuid::Uuid::parse_str(key).unwrap()
        })
        .collect();
    assert_ne!(keys[0], keys[1]);
    assert!(requests[2]
        .head
        .starts_with("GET /v1/audio/tasks/server_1 "));
    assert!(requests[3].head.starts_with("GET /v1/music/music_1 "));
    assert_eq!(
        requests[0].body,
        json!({"model":"muse-tts","input":"sample","voice":"fable","response_format":"wav","async":true})
    );
    assert_eq!(
        requests[1].body,
        json!({"model":"suno-v6-mini","prompt":"test","instrumental":true,"async":true})
    );
}

#[test]
fn audio_results_require_ordered_safe_tracks_from_the_same_task() {
    let a = "https://cdn.example/a.mp3";
    let b = "https://cdn.example/b.wav";
    let mut data = json!({"object":"audio.task","type":"music","id":"job1","data":[
        {"kind":"audio","url":a},{"kind":"text","text":"ignored"},{"kind":"audio","url":b}]});
    assert_eq!(
        transport::audio_urls(&data, Kind::Music, "job1").unwrap(),
        vec![a, b]
    );
    assert!(transport::audio_urls(&data, Kind::Audio, "job1").is_err());
    assert!(transport::audio_urls(&data, Kind::Music, "other").is_err());
    data["data"][2]["url"] = json!("http://localhost/invalid");
    assert!(transport::audio_urls(&data, Kind::Music, "job1").is_err());
    data["data"] = json!(vec![json!({"kind":"audio","url":a}); 5]);
    assert!(transport::audio_urls(&data, Kind::Music, "job1").is_err());
    data["data"] = json!([]);
    assert!(transport::audio_urls(&data, Kind::Music, "job1").is_err());
}

#[cfg(windows)]
#[test]
#[ignore = "Requires an installed Windows voice"]
fn offline_voice_generates_playable_pcm() {
    assert!(!speech::voices().unwrap().is_empty());
    let bytes = speech::render("Test", "", 1.0).unwrap();
    assert_eq!(store::inspect(&bytes), Ok(("audio/wav", Kind::Audio)));
}

#[tokio::test]
async fn uncertain_submissions_never_retry_or_surface_upstream_text() {
    for reply in [
        Reply::Http(500, "private upstream prompt fixture-device-key".into()),
        Reply::Http(408, "timeout".into()),
        Reply::Http(302, "redirect".into()),
        Reply::Http(
            400,
            json!({"error":{"code":"image_generation_outcome_unknown","message":"private prompt"}})
                .to_string(),
        ),
        Reply::Http(429, json!({"task_id":"accepted_task"}).to_string()),
        Reply::Http(202, "not-json".into()),
        Reply::Http(202, json!({"status":"processing"}).to_string()),
        Reply::Drop,
        Reply::Partial,
        Reply::Timeout,
    ] {
        let (gateway, worker) = server(vec![reply], Duration::from_millis(300)).await;
        let error = gateway
            .submit(
                "fixture-device-key",
                15,
                Kind::Image,
                false,
                &request(Kind::Image).payload(Vec::new()),
            )
            .await
            .unwrap_err();
        assert_eq!(error, "media_submit_uncertain");
        assert_eq!(worker.await.unwrap().len(), 1);
    }
}

#[tokio::test]
async fn polls_use_standard_task_paths_and_expired_has_no_result() {
    let (gateway, worker) = server(
        vec![
            Reply::Http(200, json!({"status":"processing"}).to_string()),
            Reply::Http(
                200,
                json!({"status":"done","video":{"url":"https://vidgen.x.ai/fixture"}}).to_string(),
            ),
            Reply::Http(404, "private body".into()),
        ],
        Duration::from_secs(2),
    )
    .await;
    assert_eq!(
        transport::task_status(
            &gateway
                .poll("fixture-key", Kind::Image, "image_1")
                .await
                .unwrap()
                .unwrap()
        )
        .unwrap(),
        Status::Running
    );
    assert_eq!(
        transport::task_status(
            &gateway
                .poll("fixture-key", Kind::Video, "video_1")
                .await
                .unwrap()
                .unwrap()
        )
        .unwrap(),
        Status::Completed
    );
    assert!(gateway
        .poll("fixture-key", Kind::Image, "expired_1")
        .await
        .unwrap()
        .is_none());
    let requests = worker.await.unwrap();
    assert!(requests[0]
        .head
        .starts_with("GET /v1/images/tasks/image_1 "));
    assert!(requests[1].head.starts_with("GET /v1/videos/video_1 "));
}

#[tokio::test]
async fn download_body_enforces_declared_and_chunked_limits() {
    let (gateway, worker) = server(
        vec![
            Reply::Http(200, "x".repeat(4096)),
            Reply::Raw("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\nabc\r\n3\r\ndef\r\n0\r\n\r\n"),
        ],
        Duration::from_secs(2),
    )
    .await;
    let response = gateway
        .client
        .get(format!("{}/content", gateway.base))
        .send()
        .await
        .unwrap();
    assert_eq!(
        transport::bounded_body(response, 4).await.unwrap_err(),
        "media_too_large"
    );
    let response = gateway
        .client
        .get(format!("{}/content", gateway.base))
        .send()
        .await
        .unwrap();
    assert_eq!(
        transport::bounded_body(response, 4).await.unwrap_err(),
        "media_too_large"
    );
    worker.await.unwrap();
}

#[tokio::test]
async fn videos_download_through_the_authenticated_standard_content_endpoint() {
    let bytes = mp4(b"vide");
    let (gateway, worker) = server(
        vec![Reply::Http(200, String::from_utf8(bytes.clone()).unwrap())],
        Duration::from_secs(2),
    )
    .await;
    assert_eq!(
        gateway
            .video_content("fixture-native-key", "video_1")
            .await
            .unwrap(),
        bytes
    );
    let captured = worker.await.unwrap();
    assert!(captured[0]
        .head
        .starts_with("GET /v1/videos/video_1/content HTTP/1.1"));
    assert!(captured[0]
        .head
        .to_ascii_lowercase()
        .contains("authorization: bearer fixture-native-key"));
}

#[test]
fn submit_http_error_codes_are_safe_and_preserve_uncertainty() {
    for status in [408, 409, 425, 500, 502, 503, 504] {
        assert!(
            transport::submit_status_error(reqwest::StatusCode::from_u16(status).unwrap())
                .contains("uncertain")
        );
    }
    assert_eq!(
        transport::submit_status_error(reqwest::StatusCode::UNAUTHORIZED),
        "media_unauthorized"
    );
    assert_eq!(
        transport::submit_status_error(reqwest::StatusCode::NOT_FOUND),
        "media_endpoint_unavailable"
    );
}

#[test]
fn workflow_results_require_matching_completed_task_and_safe_transport() {
    let url = "https://cdn.example.org/result.mp4";
    for mut status in [
        json!({"id":"t1","status":"completed","video_url":url}),
        json!({"task_id":"t1","status":"completed","data":[{"url":url}]}),
    ] {
        assert_eq!(transport::video_result(&status, "t1"), Ok(Some(url)));
        assert!(transport::video_result(&status, "other").is_err());
        status["status"] = json!("running");
        assert!(transport::video_result(&status, "t1").is_err());
    }
    let mut status = json!({"id":"t1","status":"completed","video_url":"http://localhost/file"});
    assert!(transport::video_result(&status, "t1").is_err());
    status["video_url"] = json!("https://media.example.org/v1/videos/t1/content");
    assert_eq!(transport::video_result(&status, "t1"), Ok(None));
}

#[test]
fn muse_extension_requires_an_explicit_billable_duration_and_media_group() {
    for (group, duration, ok) in [
        (15, None, false),
        (35, Some(4), false),
        (15, Some(16), false),
        (15, Some(15), true),
    ] {
        let request: MediaRequest = serde_json::from_value(json!({
            "group":group,"kind":"video","model":"muse-video-2.0","prompt":"fixture","duration":duration,
            "references":[],"videoOptions":{"mode":"extend","previousVideoUrl":"https://cdn.example.org/a.mp4"}
        })).unwrap();
        assert_eq!(request.validate().is_ok(), ok);
    }
}

#[test]
fn media_approval_permits_are_single_use_and_bound_to_session_and_request() {
    let session = uuid::Uuid::new_v4();
    let other_session = uuid::Uuid::new_v4();
    let req1 = request(Kind::Image);
    let mut req2 = request(Kind::Image);
    req2.prompt = "second prompt".into();

    let token = mint_test_approval("user@example.test", session, &[&req1, &req2]);

    // Wrong session or wrong account must fail.
    assert_eq!(
        consume_approval_permit(&token, other_session, "user@example.test", &req1),
        Err("media_unapproved")
    );
    assert_eq!(
        consume_approval_permit(&token, session, "other@example.test", &req1),
        Err("media_unapproved")
    );

    // Tampered request payload must fail without consuming valid slots.
    let mut tampered = request(Kind::Image);
    tampered.model = "different-model".into();
    assert_eq!(
        consume_approval_permit(&token, session, "user@example.test", &tampered),
        Err("media_unapproved")
    );

    // Each approved slot succeeds exactly once.
    assert_eq!(
        consume_approval_permit(&token, session, "user@example.test", &req1),
        Ok(())
    );
    assert_eq!(
        consume_approval_permit(&token, session, "user@example.test", &req1),
        Err("media_unapproved")
    );
    assert_eq!(
        consume_approval_permit(&token, session, "user@example.test", &req2),
        Ok(())
    );
    assert_eq!(
        consume_approval_permit(&token, session, "user@example.test", &req2),
        Err("media_unapproved")
    );
}

#[test]
fn workspace_bridge_saves_without_overwrite_and_rejects_traversal() {
    let sandbox = Sandbox::new();
    let store = sandbox.store("bridge@example.test");
    let asset = store.save(&png(), Some(Kind::Image)).unwrap();
    let workspace = sandbox.0.join("project");
    fs::create_dir_all(&workspace).unwrap();

    assert_eq!(
        save_asset_to_workspace_root(&store, &asset.id, &workspace, "../escape", None),
        Err("media_invalid_path")
    );
    assert_eq!(
        save_asset_to_workspace_root(&store, &asset.id, &workspace, ".hidden", None),
        Err("media_invalid_path")
    );

    let first = save_asset_to_workspace_root(
        &store,
        &asset.id,
        &workspace,
        "assets/vand",
        Some("hero-banner"),
    )
    .unwrap();
    assert_eq!(first.relative_path, "assets/vand/hero-banner.png");
    let second = save_asset_to_workspace_root(
        &store,
        &asset.id,
        &workspace,
        "assets/vand",
        Some("hero-banner"),
    )
    .unwrap();
    assert_eq!(second.relative_path, "assets/vand/hero-banner-1.png");
    assert_eq!(fs::read(&first.absolute_path).unwrap(), fs::read(&second.absolute_path).unwrap());

    let imported = store.import(&PathBuf::from(&first.absolute_path)).unwrap();
    assert_eq!(imported.id, asset.id);
}
