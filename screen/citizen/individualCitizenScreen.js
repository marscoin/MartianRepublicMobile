import React, { useEffect, useState } from 'react';
import { ScrollView, Dimensions, Image, Linking, StyleSheet, View, Text, TouchableOpacity } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { Icon } from 'react-native-elements';
import axios from 'axios';
import { SafeAreaView } from 'react-native-safe-area-context';
import Video from 'react-native-video';
import Clipboard from '@react-native-clipboard/clipboard';
import Snackbar from 'react-native-snackbar';

const windowWidth = Dimensions.get('window').width;

const ADDRESS = /^M[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const httpsLink = link => (typeof link === 'string' && link.trim().startsWith('https://') ? link.trim() : null);
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

// A citizen's or applicant's public profile. Opened with a person from the
// citizens lists, or with only their civic address (Public Square, the
// endorsement screen); what the Republic has on record now fills in the rest.
const IndividualCitizenScreen = () => {
    const navigation = useNavigation();
    const route = useRoute();
    const person = route.params?.person ?? { address: route.params?.address };
    const address = person?.address;

    const [userData, setUserData] = useState({});
    const [videoError, setVideoError] = useState(false);

    const copyToClipboard = (value) => {
        Clipboard.setString(value);

        Snackbar.show({
          text: `${value} copied to clipboard!`,
          duration: Snackbar.LENGTH_SHORT,
          numberOfLines: 5
        });
    };

    useEffect(() => {
        let active = true;
        if (ADDRESS.test(address || '')) {
            axios
                .get(`https://martianrepublic.org/api/citizen/${encodeURIComponent(address)}`, { timeout: 10000 })
                .then(response => {
                    if (active) setUserData(response?.data || {});
                })
                .catch(() => {
                    // Shown with what came with the person.
                });
        }
        return () => {
            active = false;
        };
    }, [address]);

    // The Republic's record now, else what came with the person.
    const citizen = userData.citizen || person?.user?.citizen || person?.citizen || {};
    const photo = httpsLink(citizen.avatar_link);
    const video = httpsLink(citizen.liveness_link);
    const fullName = [text(citizen.firstname), text(citizen.lastname)].filter(Boolean).join(' ') || text(person?.user?.fullname);
    const shownName = text(citizen.displayname);
    const displayName = shownName && shownName !== fullName ? shownName : null;
    const isCitizen = person?.user?.profile?.citizen === 1 || userData.profile?.isCitizen === 1;
    const activity = Array.isArray(userData.activity) ? userData.activity : [];
    const since = person?.mined || activity.find(item => item?.tag === (isCitizen ? 'CT' : 'GP') && item?.mined)?.mined;
    const sinceDate = since ? new Date(String(since).replace(' ', 'T')) : null;
    const endorsements = person?.user?.profile?.endorse_cnt;
    const applicationLink = text(person?.embedded_link);
    const bio = text(citizen.shortbio);

  return (
    <SafeAreaView style={styles.screen}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={styles.back}
          onPress={()=>navigation.goBack()}
        >
          <Icon name="chevron-left" size={20} type="font-awesome-5" color="white" />
        </TouchableOpacity>
        <View style={styles.root}>
            <ScrollView
                style={styles.root}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={styles.scrollContent}
            >
                {photo ?
                    <Image source={{ uri: photo }} style={styles.profileImage} testID="ProfilePhoto" />
                :
                    <View style={[styles.profileImage, styles.noPhoto]} testID="ProfileNoPhoto">
                        <Icon name="camera-off" type="feather" size={32} color="#8A8A8E" />
                        <Text style={styles.placeholderText}>NO PHOTO</Text>
                    </View>
                }

                {fullName &&
                    <Text numberOfLines={2} style={styles.citizenName}>{fullName}</Text>
                }
                {displayName &&
                    <Text numberOfLines={2} style={styles.displayname}>{displayName}</Text>
                }

                <Text numberOfLines={1} style={styles.header}>Civic address</Text>
                <TouchableOpacity style={styles.txtCont} onLongPress={() => address && copyToClipboard(address)}>
                    <Text numberOfLines={2} style={styles.txt}>{address || 'Unknown'} </Text>
                </TouchableOpacity>

                {sinceDate && !Number.isNaN(sinceDate.getTime()) &&
                <>
                    <Text numberOfLines={1} style={styles.header}>
                        {isCitizen ? 'MCR Citizen since' : 'MCR Public since'}
                    </Text>
                    <View style={styles.txtCont}>
                        <Text numberOfLines={2} style={styles.txt}>{sinceDate.toLocaleDateString()} </Text>
                    </View>
                </>
                }

                {typeof endorsements !== 'undefined' && endorsements !== null &&
                <>
                    <Text numberOfLines={1} style={styles.header}>Endorsements</Text>
                    <View style={styles.txtCont}>
                    <Text numberOfLines={1} style={styles.txt}>{endorsements}</Text>
                    </View>
                </>
                }

                {bio &&
                <>
                <Text numberOfLines={1} style={styles.header}>Short Bio </Text>
                <View style={styles.txtCont} >
                    <Text numberOfLines={50} style={styles.txt}>{bio} </Text>
                </View>
                </>}

                {applicationLink &&
                <>
                <Text numberOfLines={2} style={styles.header}>IPFS application link </Text>
                <TouchableOpacity style={styles.txtCont} onLongPress={() => copyToClipboard(applicationLink)}>
                    <Text numberOfLines={3} style={styles.txt}>{applicationLink} </Text>
                </TouchableOpacity>
                </>}

                <Text numberOfLines={2} style={styles.header}>Liveness Video Proof </Text>

                {video && !videoError ?
                    <Video
                        source={{ uri: video }}
                        style={styles.videoPlayer}
                        resizeMode='contain'
                        paused={true}
                        controls={true}
                        onError={() => setVideoError(true)}
                        testID="ProfileVideo"
                    />
                :
                    <View style={styles.videoPlaceholder}>
                        <Text style={styles.placeholderText}>VIDEO UNAVAILABLE</Text>
                    </View>
                }
                {video &&
                <>
                    {/* The in-app player cannot play every format (iOS has no WebM): the browser can. */}
                    <TouchableOpacity accessibilityRole="button" style={styles.openVideo} onPress={() => Linking.openURL(video).catch(() => {})} testID="ProfileOpenVideo">
                        <Icon name="external-link" type="feather" size={16} color="#FF7400" />
                        <Text style={styles.openVideoText}>Open video</Text>
                    </TouchableOpacity>
                    <Text numberOfLines={1} style={styles.header}>Video link </Text>
                    <TouchableOpacity style={styles.txtCont} onLongPress={() => copyToClipboard(video)}>
                        <Text numberOfLines={3} style={styles.txt}>{video} </Text>
                    </TouchableOpacity>
                </>}

            </ScrollView>
        </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
    root: {
        flex:1,
    },
    // marginBottom -80 sticks the screen to the tab bar.
    screen: { flex: 1, marginBottom: -80 },
    back: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 20, marginLeft: 20 },
    scrollContent: { paddingBottom: 100 },
    profileImage: {
        width: windowWidth * 0.9,
        height: windowWidth * 0.7,
        borderRadius: 10,
        marginHorizontal: 20,
        alignSelf: 'center'
    },
    citizenName: {
        fontSize: 28,
        color:  '#FF7400',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"500",
        letterSpacing: 1.1, 
        marginHorizontal: 20,
        marginTop: 20
    },
    header: {
        fontSize: 18,
        color:  'white',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"500",
        letterSpacing: 1.1, 
        marginHorizontal: 20,
        marginTop: 20
    },
    displayname: {
        fontSize: 18,
        color:  'white',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"500",
        letterSpacing: 1.1, 
        marginHorizontal: 20,
        opacity: 0.7,
        // marginTop: 20
    },
    txt: {
        fontSize: 14,
        color:  'white',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"400",
        letterSpacing: 1.1, 
    },
    txtCont: {
        backgroundColor: '#2F2D2B',
        fontFamily: 'ChakraPetch-Regular',
        fontWeight:"400",
        letterSpacing: 1.1, 
        marginHorizontal: 20,
        marginTop: 7,
        padding: 10
    },
    videoPlayer: {
        width: 240,
        height: 160,
        alignSelf: 'center',
        marginTop: 20
    },
    openVideo: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'center',
        gap: 8,
        marginTop: 14,
        paddingVertical: 8,
        paddingHorizontal: 14,
    },
    openVideoText: {
        color: '#FF7400',
        fontSize: 16,
        fontFamily: 'ChakraPetch-Regular',
    },
    noPhoto: {
        backgroundColor: '#2F2D2B',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 10,
    },
    videoPlaceholder: {
        width: 240,
        height: 160,
        backgroundColor: '#2F2D2B',
        justifyContent: 'center',
        alignItems: 'center',
        alignSelf: 'center',
        marginTop: 10
      },
      placeholderText: {
        color: 'white',
        fontSize: 16,
        textAlign: 'center',
      },
});

export default IndividualCitizenScreen;
