#!/usr/bin/env python3
import sys
import json
import os

def main():
    if len(sys.argv) < 2 or not sys.argv[1].strip():
        print(json.dumps({"error": "No username provided"}))
        sys.exit(0)

    username = sys.argv[1].strip().lstrip('@')
    session_file = sys.argv[2].strip() if len(sys.argv) > 2 and sys.argv[2].strip() else None

    try:
        import instaloader  # type: ignore
    except ImportError:
        print(json.dumps({"error": "instaloader library is not installed. Run 'pip install instaloader'"}))
        sys.exit(0)

    try:
        L = instaloader.Instaloader(
            download_pictures=False,
            download_videos=False,
            download_video_thumbnails=False,
            download_geotags=False,
            download_comments=False,
            save_metadata=False,
            compress_json=False,
            quiet=True
        )

        if session_file and os.path.exists(session_file):
            try:
                try:
                    L.load_session_from_file(username="", filename=session_file)
                except TypeError:
                    L.load_session_from_file(session_file)
            except Exception as se:
                # Log session load error to JSON or fallback
                pass

        profile = instaloader.Profile.from_username(L.context, username)

        last_post_date = None
        try:
            posts = profile.get_posts()
            first_post = next(posts, None)
            if first_post:
                if hasattr(first_post, 'date_utc') and first_post.date_utc:
                    last_post_date = first_post.date_utc.isoformat()
                elif hasattr(first_post, 'date') and first_post.date:
                    last_post_date = first_post.date.isoformat()
        except Exception:
            pass

        data = {
            "handle": profile.username,
            "followerCount": getattr(profile, 'followers', None),
            "followingCount": getattr(profile, 'followees', None),
            "postCount": getattr(profile, 'mediacount', None),
            "bio": getattr(profile, 'biography', None),
            "externalUrl": getattr(profile, 'external_url', None),
            "isVerified": getattr(profile, 'is_verified', False),
            "isBusinessAccount": getattr(profile, 'is_business_account', False),
            "profilePicUrl": getattr(profile, 'profile_pic_url', None),
            "lastPostDate": last_post_date
        }
        print(json.dumps(data))

    except instaloader.exceptions.ProfileNotExistsException:
        print(json.dumps({"error": f"Profile '{username}' does not exist"}))
    except instaloader.exceptions.PrivateProfileNotViewableException:
        print(json.dumps({"error": f"Profile '{username}' is private"}))
    except instaloader.exceptions.ConnectionException as e:
        print(json.dumps({"error": f"Instaloader connection error or rate limit: {str(e)}"}))
    except Exception as e:
        print(json.dumps({"error": f"Instaloader error fetching profile '{username}': {str(e)}"}))

if __name__ == '__main__':
    main()
